import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type CheckAppSsrBundlesOptions = {
  readonly outputDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
};

export type CheckAppSsrBundlesResult = {
  readonly chunkCount: number;
  readonly durationMs: number;
};

export type ServerModuleEdges = {
  readonly staticImports: readonly string[];
  readonly dynamicImports: readonly string[];
};

type MissingImport = {
  readonly from: string;
  readonly target: string;
};

type ChildImportReport = {
  readonly imported: number;
  readonly failures: readonly { readonly file: string; readonly error: string }[];
};

const DEFAULT_IMPORT_TIMEOUT_MS = 60_000;

const STATIC_IMPORT_RE =
  /(?:^|\n)\s*(?:import|export)\s+[^"'\n;]*?from\s*["'](\.[^"']+)["']|(?:^|\n)\s*import\s*["'](\.[^"']+)["']/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/g;

function readModuleEdges(file: string): ServerModuleEdges {
  const code = readFileSync(file, "utf8");
  const staticSpecifiers = new Set<string>();
  for (const match of code.matchAll(STATIC_IMPORT_RE)) {
    const spec = match[1] ?? match[2];
    if (spec) staticSpecifiers.add(spec);
  }
  const dynamicSpecifiers = new Set<string>();
  for (const line of code.split("\n")) {
    if (/^\s*(?:\*|\/\/|\/\*)/.test(line) || line.includes("@typedef")) continue;
    for (const match of line.matchAll(DYNAMIC_IMPORT_RE)) {
      const spec = match[1];
      if (spec) dynamicSpecifiers.add(spec);
    }
  }
  const dir = path.dirname(file);
  return {
    staticImports: [...staticSpecifiers].map((spec) => path.resolve(dir, spec)),
    dynamicImports: [...dynamicSpecifiers].map((spec) => path.resolve(dir, spec)),
  };
}

/**
 * Walks all `.mjs` modules under a built `.output/server` directory (skipping
 * `node_modules`) and maps each module to its resolved static and dynamic
 * relative imports.
 */
export function buildServerImportGraph(serverDir: string): Map<string, ServerModuleEdges> {
  const graph = new Map<string, ServerModuleEdges>();
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (fullPath.endsWith(".mjs")) files.push(fullPath);
    }
  };
  walk(serverDir);
  files.sort();
  for (const file of files) {
    graph.set(file, readModuleEdges(file));
  }
  return graph;
}

function collectReachableServerChunks(serverDir: string): {
  readonly chunksToImport: string[];
  readonly missing: MissingImport[];
} {
  const entry = path.join(serverDir, "index.mjs");
  if (!existsSync(entry)) {
    throw new Error(`Built app server entry not found: ${entry}`);
  }

  const graph = buildServerImportGraph(serverDir);
  const libsPrefix = `${path.join(serverDir, "_libs")}${path.sep}`;
  const visited = new Set<string>();
  const missing: MissingImport[] = [];
  const queue: { readonly from: string; readonly target: string }[] = [
    { from: entry, target: entry },
  ];

  const drainQueue = (): void => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (!next) continue;
      if (visited.has(next.target)) continue;
      const edges = graph.get(next.target);
      if (!edges) {
        if (!existsSync(next.target)) {
          missing.push({
            from: path.relative(serverDir, next.from),
            target: path.relative(serverDir, next.target),
          });
          continue;
        }
        visited.add(next.target);
        continue;
      }
      visited.add(next.target);
      for (const dep of [...edges.staticImports, ...edges.dynamicImports]) {
        if (!visited.has(dep)) queue.push({ from: next.target, target: dep });
      }
    }
  };

  drainQueue();
  for (const mod of graph.keys()) {
    if (!mod.startsWith(libsPrefix) && !visited.has(mod)) {
      queue.push({ from: mod, target: mod });
      drainQueue();
    }
  }

  const chunksToImport = [...visited]
    .filter((file) => file !== entry && !file.startsWith(libsPrefix) && file.endsWith(".mjs"))
    .sort();
  return { chunksToImport, missing };
}

const CHILD_IMPORT_SCRIPT = `
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { serverDir, files } = JSON.parse(fs.readFileSync(0, "utf8"));
const failures = [];
for (const file of files) {
  process.send({ importing: path.relative(serverDir, file) });
  try {
    await import(pathToFileURL(file).href);
  } catch (error) {
    failures.push({
      file: path.relative(serverDir, file),
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  }
}
process.send({ imported: files.length, failures }, () => process.exit(0));
`;

function importChunksInChild(
  serverDir: string,
  files: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<ChildImportReport> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", CHILD_IMPORT_SCRIPT], {
      cwd: path.dirname(serverDir),
      env,
      stdio: ["pipe", "pipe", "pipe", "ipc"],
    });
    let stdout = "";
    let stderr = "";
    let report: ChildImportReport | undefined;
    let currentFile: string | undefined;
    let settled = false;

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      const detail = currentFile ? ` while importing ${currentFile}` : "";
      const output = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
      finish(() =>
        reject(
          new Error(
            `SSR bundle import worker timed out after ${timeoutMs}ms${detail}.${output ? `\n${output}` : ""}`,
          ),
        ),
      );
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("message", (msg: unknown) => {
      if (!msg || typeof msg !== "object") return;
      if ("importing" in msg && typeof msg.importing === "string") {
        currentFile = msg.importing;
        return;
      }
      if ("failures" in msg && "imported" in msg) {
        report = msg as ChildImportReport;
      }
    });
    child.once("error", (error) => {
      finish(() => reject(error));
    });
    child.once("exit", (code, signal) => {
      if (code !== 0 || !report) {
        const output = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
        finish(() =>
          reject(
            new Error(
              `SSR bundle import worker failed (code=${code}, signal=${signal}).${output ? `\n${output}` : ""}`,
            ),
          ),
        );
        return;
      }
      const finalReport = report;
      finish(() => resolve(finalReport));
    });

    child.stdin?.end(JSON.stringify({ serverDir, files }));
  });
}

/**
 * Verifies every route/page and SSR chunk under `<outputDir>/server` can be
 * resolved and imported in a fresh Node process with production env.
 */
export async function checkAppSsrBundles(
  options: CheckAppSsrBundlesOptions,
): Promise<CheckAppSsrBundlesResult> {
  const startedAt = Date.now();
  const serverDir = path.resolve(options.outputDir, "server");
  const { chunksToImport, missing } = collectReachableServerChunks(serverDir);

  if (missing.length > 0) {
    const lines = missing.map((m) => `  - ${m.target} (imported by ${m.from})`);
    throw new Error(`App server build is missing referenced chunks:\n${lines.join("\n")}`);
  }

  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    ...options.env,
  };
  const timeoutMs = options.timeoutMs ?? DEFAULT_IMPORT_TIMEOUT_MS;
  const report = await importChunksInChild(serverDir, chunksToImport, env, timeoutMs);
  if (report.failures.length > 0) {
    const lines = report.failures.map((f) => `  - ${f.file}: ${f.error}`);
    throw new Error(`App SSR bundle import check failed:\n${lines.join("\n")}`);
  }

  return {
    chunkCount: report.imported,
    durationMs: Date.now() - startedAt,
  };
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const outputDir = path.resolve(process.argv[2] ?? "apps/app/.output");
  checkAppSsrBundles({ outputDir, env: { ...process.env, NODE_ENV: "production" } })
    .then((result) => {
      console.log(
        `App SSR bundle import smoke passed (${result.chunkCount} chunks in ${result.durationMs}ms).`,
      );
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
