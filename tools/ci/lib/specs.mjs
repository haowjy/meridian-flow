import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import ts from "@typescript/typescript6";

const IGNORED_DIRS = new Set([
  ".git",
  ".nx",
  ".meridian",
  "_apalache-out",
  "dist",
  "node_modules",
  "out",
]);

export function discoverSpecs(rootDir = process.cwd()) {
  const specs = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".spec.json")) {
        const raw = JSON.parse(readFileSync(full, "utf8"));
        const relManifest = path.relative(rootDir, full).split(path.sep).join("/");
        const specPath = path
          .relative(rootDir, path.resolve(path.dirname(full), raw.spec))
          .split(path.sep)
          .join("/");
        specs.push({
          ...raw,
          manifestPath: relManifest,
          absManifestPath: full,
          specPath,
          absSpecPath: path.resolve(rootDir, specPath),
        });
      }
    }
  }
  walk(rootDir);
  return specs.sort((a, b) => a.name.localeCompare(b.name));
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function normalizeTsSlice(slice) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    /* skipTrivia */ true,
    ts.LanguageVariant.Standard,
    slice,
  );
  const tokens = [];
  for (;;) {
    const kind = scanner.scan();
    if (kind === ts.SyntaxKind.EndOfFileToken) break;
    tokens.push(`${kind}:${scanner.getTokenText()}`);
  }
  return tokens.join("\n");
}

function findTopLevelSymbolNode(sf, symbolName) {
  for (const stmt of sf.statements) {
    if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt)) &&
      stmt.name?.text === symbolName
    ) {
      return stmt;
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === symbolName) {
          return decl;
        }
      }
    }
  }
  return null;
}

export function extractNormalizedSymbol(sourceText, filePath, symbolName) {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const node = findTopLevelSymbolNode(sf, symbolName);
  if (!node) {
    return { ok: false, reason: `symbol "${symbolName}" not found in ${filePath}` };
  }
  const slice = sourceText.slice(node.getStart(sf), node.getEnd());
  const normalized = normalizeTsSlice(slice);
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

export function gitRefReader(ref, rootDir = process.cwd()) {
  return (relPath) => {
    try {
      return execFileSync("git", ["show", `${ref}:${relPath}`], {
        cwd: rootDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return null;
    }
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
    if (expectFailure && typeof error?.status === "number" && error.status !== 0) {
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
