import { execFileSync } from "node:child_process";
import { discoverSpecs } from "./lib/spec-manifests.mjs";
import { computeSpecFingerprints, diskReader, runSpecChecks } from "./lib/specs.mjs";

const args = process.argv.slice(2);
// In CI (the `Deploy` workflow on `main` has an empty diff vs `origin/main`), always run Quint models.
const runAllModels = args.includes("--all") || process.env.CI === "true";
const rootDir = process.cwd();
const specs = discoverSpecs(rootDir);

if (specs.length === 0) {
  console.log("check:specs: no *.spec.json files found.");
  process.exit(0);
}

function changedFilesVsMain() {
  try {
    const out = execFileSync("git", ["diff", "--name-only", "origin/main...HEAD"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const status = execFileSync("git", ["status", "--porcelain"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const set = new Set(
      out
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    );
    for (const line of status.split("\n")) {
      const file = line.slice(3).trim();
      if (file) set.add(file);
    }
    return set;
  } catch {
    return null;
  }
}

// The approval is whatever the manifest's last commit recorded, so diff the code from there.
function diffSinceApproval(manifestPath, files) {
  if (files.length === 0) return null;
  try {
    const approvedAt = execFileSync("git", ["log", "-1", "--format=%H", "--", manifestPath], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!approvedAt) return null;
    const diff = execFileSync("git", ["diff", approvedAt, "--", ...files], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!diff) return null;
    const lines = diff.split("\n");
    const shown =
      lines.length > 80
        ? `${lines.slice(0, 80).join("\n")}\n... (${lines.length - 80} more lines truncated)`
        : diff;
    return { approvedAt, diff: shown };
  } catch {
    return null;
  }
}

const changed = changedFilesVsMain();
const read = diskReader(rootDir);
let failed = false;

for (const spec of specs) {
  const current = computeSpecFingerprints(spec, read);
  const approval = spec.approval ?? {};
  const recordedSymbols = approval.symbols ?? {};

  if (!current.ok) {
    failed = true;
    console.error(`\n[check:specs] FAIL ${spec.name} (${spec.manifestPath}):`);
    for (const err of current.errors) console.error(`  - ${err}`);
    console.error(`  Fix the target declaration or update ${spec.manifestPath}, then run:`);
    console.error(`    pnpm spec:approve ${spec.name}`);
    continue;
  }

  const driftedSymbols = [];
  const driftedFiles = new Set();
  const allKeys = new Set([...Object.keys(recordedSymbols), ...Object.keys(current.symbols)]);
  for (const key of [...allKeys].sort()) {
    if (recordedSymbols[key] !== current.symbols[key]) {
      driftedSymbols.push(key);
      driftedFiles.add(key.split("#")[0]);
    }
  }

  const codeMismatch = approval.fingerprint !== current.fingerprint;
  const specMismatch = approval.specFingerprint !== current.specFingerprint;

  if (codeMismatch || specMismatch) {
    failed = true;
    console.error(
      `\n[check:specs] FAIL ${spec.name} (${spec.manifestPath}): fingerprint drift detected`,
    );
    if (codeMismatch) {
      console.error(`  recorded code fingerprint: ${approval.fingerprint ?? "(none)"}`);
      console.error(`  current  code fingerprint: ${current.fingerprint}`);
      if (driftedSymbols.length > 0) {
        console.error("  changed symbols:");
        for (const sym of driftedSymbols) console.error(`    - ${sym}`);
      }
      const since = diffSinceApproval(spec.manifestPath, [...driftedFiles]);
      if (since) {
        console.error(`\n  code diff since approval (${since.approvedAt}):\n`);
        for (const line of since.diff.split("\n")) console.error(`    ${line}`);
        console.error("");
      }
    }
    if (specMismatch) {
      console.error(`  recorded spec fingerprint: ${approval.specFingerprint ?? "(none)"}`);
      console.error(`  current  spec fingerprint: ${current.specFingerprint}`);
      console.error(`  spec file changed: ${spec.specPath}`);
    }
    console.error(`  Review the spec against the code change, then re-approve with:`);
    console.error(`    pnpm spec:approve ${spec.name}`);
    continue;
  }

  const specTouched =
    runAllModels ||
    changed === null ||
    changed.has(spec.specPath) ||
    changed.has(spec.manifestPath) ||
    (spec.targets ?? []).some((t) => changed.has(t.file));

  if (specTouched) {
    const { durationMs } = runSpecChecks(spec, { rootDir, runVerify: false, runMutants: true });
    console.log(
      `[check:specs] OK ${spec.name} (fingerprint + quint run + mutants, ${durationMs}ms)`,
    );
  } else {
    console.log(`[check:specs] OK ${spec.name} (fingerprint verified)`);
  }
}

if (failed) process.exit(1);
