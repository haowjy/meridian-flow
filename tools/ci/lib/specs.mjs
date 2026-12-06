import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { parseAst } from "rolldown/parseAst";

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// Every top-level declaration of the name: overload signatures and their body, merged
// interfaces. Hashing only the first would let the implementation change unnoticed.
function topLevelDeclarations(program, symbolName) {
  const found = [];
  for (const stmt of program.body) {
    const decl =
      stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration"
        ? stmt.declaration
        : stmt;
    if (!decl) continue;
    if (decl.type === "VariableDeclaration") {
      for (const d of decl.declarations)
        if (d.id.type === "Identifier" && d.id.name === symbolName) found.push(d);
    } else if (decl.id?.name === symbolName) {
      found.push(decl);
    }
  }
  return found;
}

// The parsed tree has no comments or parentheses; dropping positions and `raw` leaves
// formatting and quote style out of the hash while every token's meaning stays in.
const formattingKeys = new Set(["start", "end", "raw"]);

export function extractNormalizedSymbol(sourceText, filePath, symbolName) {
  const lang = filePath.endsWith(".tsx") ? "tsx" : "ts";
  const nodes = topLevelDeclarations(parseAst(sourceText, { lang }, filePath), symbolName);
  if (nodes.length === 0) {
    return { ok: false, reason: `symbol "${symbolName}" not found in ${filePath}` };
  }
  const normalized = JSON.stringify(nodes, (key, value) => {
    if (formattingKeys.has(key)) return undefined;
    if (typeof value === "bigint") return `${value}n`;
    return value;
  });
  return { ok: true, normalized, hash: sha256(normalized) };
}

export function normalizeQuintSpec(text) {
  return text
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function computeSpecFingerprints(spec, readFileText) {
  const errors = [];
  const symbols = {};
  const changedFiles = new Set();

  for (const target of spec.targets ?? []) {
    const source = readFileText(target.file);
    if (source === null) {
      errors.push(`missing target file: ${target.file}`);
      changedFiles.add(target.file);
      continue;
    }
    for (const symbolName of target.symbols ?? []) {
      const key = `${target.file}#${symbolName}`;
      const extracted = extractNormalizedSymbol(source, target.file, symbolName);
      if (!extracted.ok) {
        errors.push(`missing target symbol: ${key} (${extracted.reason})`);
        changedFiles.add(target.file);
      } else {
        symbols[key] = extracted.hash;
      }
    }
  }

  const sortedKeys = Object.keys(symbols).sort();
  const combined = sortedKeys.map((key) => `${key}=${symbols[key]}`).join("\n");
  const fingerprint = sha256(combined);

  const specSource = readFileText(spec.specPath);
  let specFingerprint = null;
  if (specSource === null) {
    errors.push(`missing spec file: ${spec.specPath}`);
  } else {
    specFingerprint = sha256(normalizeQuintSpec(specSource));
  }

  return {
    ok: errors.length === 0,
    errors,
    symbols,
    fingerprint,
    specFingerprint,
  };
}

export function diskReader(rootDir = process.cwd()) {
  return (relPath) => {
    const abs = path.resolve(rootDir, relPath);
    if (!existsSync(abs)) return null;
    return readFileSync(abs, "utf8");
  };
}

function envWithJava() {
  const env = { ...process.env };
  const brewJavaBin = "/opt/homebrew/opt/openjdk/bin";
  if (existsSync(path.join(brewJavaBin, "java")) && !(env.PATH ?? "").includes(brewJavaBin)) {
    env.PATH = `${brewJavaBin}:${env.PATH ?? ""}`;
  }
  return env;
}

export function hasWorkingJava() {
  try {
    execFileSync("java", ["-version"], {
      env: envWithJava(),
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function runQuint(args, rootDir, { expectFailure = false, quiet = false } = {}) {
  const env = envWithJava();
  try {
    const out = execFileSync("pnpm", ["exec", "quint", ...args], {
      cwd: rootDir,
      env,
      encoding: "utf8",
      stdio: quiet ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
    });
    if (expectFailure) {
      throw new Error(`Expected quint ${args.join(" ")} to fail (mutant check), but it passed.`);
    }
    return out;
  } catch (error) {
    // A mutant must die by violating the invariant; a typo or type error also exits non-zero.
    if (expectFailure && /Invariant violated/.test(`${error.stdout}${error.stderr}`)) {
      return error.stdout ?? "";
    }
    throw error;
  }
}

export function runSpecChecks(
  spec,
  { rootDir = process.cwd(), runVerify = false, runMutants = false } = {},
) {
  const startMs = Date.now();
  runQuint(["typecheck", spec.specPath], rootDir, { quiet: true });

  const sim = spec.simulation ?? { maxSamples: 10000, maxSteps: 15 };
  runQuint(
    [
      "run",
      `--main=${spec.main}`,
      `--invariant=${spec.invariant}`,
      `--max-samples=${sim.maxSamples}`,
      `--max-steps=${sim.maxSteps}`,
      "--verbosity=1",
      spec.specPath,
    ],
    rootDir,
    { quiet: true },
  );

  if (runMutants && Array.isArray(spec.mutants)) {
    for (const mutant of spec.mutants) {
      runQuint(
        [
          "run",
          `--main=${mutant.main}`,
          `--invariant=${mutant.invariant ?? spec.invariant}`,
          `--max-samples=${sim.maxSamples}`,
          `--max-steps=${sim.maxSteps}`,
          "--verbosity=0",
          spec.specPath,
        ],
        rootDir,
        { expectFailure: true, quiet: true },
      );
    }
  }

  let verified = false;
  if (runVerify && spec.verify?.maxSteps) {
    if (!hasWorkingJava()) {
      throw new Error(
        "Java is required for `quint verify` (Apalache). Install via `brew install openjdk` or pass `--no-verify`.",
      );
    }
    try {
      runQuint(
        [
          "verify",
          `--main=${spec.main}`,
          `--invariant=${spec.invariant}`,
          `--max-steps=${spec.verify.maxSteps}`,
          "--verbosity=1",
          spec.specPath,
        ],
        rootDir,
        { quiet: true },
      );
      verified = true;
    } finally {
      const apalacheOut = path.resolve(rootDir, "_apalache-out");
      if (existsSync(apalacheOut)) rmSync(apalacheOut, { recursive: true, force: true });
    }
  }

  return { durationMs: Date.now() - startMs, verified };
}
