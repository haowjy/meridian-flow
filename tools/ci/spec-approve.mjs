import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { computeSpecFingerprints, discoverSpecs, diskReader, runSpecChecks } from "./lib/specs.mjs";

const args = process.argv.slice(2);
const skipVerify = args.includes("--no-verify");
const name = args.find((arg) => !arg.startsWith("-"));
const rootDir = process.cwd();
const specs = discoverSpecs(rootDir);

if (!name) {
  console.error("Usage: pnpm spec:approve <spec-name> [--no-verify]");
  if (specs.length > 0) {
    console.error(`Available specs: ${specs.map((s) => s.name).join(", ")}`);
  }
  process.exit(1);
}

const spec = specs.find((s) => s.name === name);
if (!spec) {
  console.error(
    `Unknown spec "${name}". Available specs: ${specs.map((s) => s.name).join(", ") || "(none)"}`,
  );
  process.exit(1);
}

const current = computeSpecFingerprints(spec, diskReader(rootDir));
if (!current.ok) {
  console.error(`Cannot approve "${name}" — missing targets:`);
  for (const err of current.errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`[spec:approve] Checking "${name}" (${spec.specPath})...`);
const { durationMs, verified } = runSpecChecks(spec, {
  rootDir,
  runVerify: !skipVerify,
  runMutants: true,
});

const headCommit = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: rootDir,
  encoding: "utf8",
}).trim();

const manifest = JSON.parse(readFileSync(spec.absManifestPath, "utf8"));
manifest.approval = {
  fingerprint: current.fingerprint,
  specFingerprint: current.specFingerprint,
  approvedCommit: headCommit,
  symbols: current.symbols,
};
writeFileSync(spec.absManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
try {
  execFileSync("pnpm", ["exec", "biome", "format", "--write", spec.absManifestPath], {
    cwd: rootDir,
    stdio: ["ignore", "ignore", "ignore"],
  });
} catch {
  // Formatting is best-effort if biome is unavailable.
}

console.log(
  `[spec:approve] Approved "${name}" (${durationMs}ms, quint run + mutants${verified ? " + Apalache verify" : ""}) -> ${spec.manifestPath}`,
);
console.log(`  code fingerprint: ${current.fingerprint}`);
console.log(`  spec fingerprint: ${current.specFingerprint}`);
