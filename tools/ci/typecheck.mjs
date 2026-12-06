#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { affectedProjects, loadWorkspaceGraph, REPO_ROOT } from "./workspace-graph.mjs";

const tscBin = fileURLToPath(new URL("../../node_modules/.bin/tsc", import.meta.url));
const cacheDir = join(REPO_ROOT, "node_modules/.cache/tsc");

const DOCS_ONLY_RE = /(\.(md|mdc|markdown|txt|rst)$|(^|\/)\.context\/)/i;

// Root and shared compiler/dependency inputs that can affect every project's typecheck.
const SHARED_CONFIG_PATTERNS = [
  /^[^/]+\.(json|yaml|yml|js|cjs|mjs|ts|cts|mts)$/,
  /^\.npmrc$/,
  /^packages\/tsconfig.*\.json$/,
  /^patches\//,
  /^tools\/ci\/(typecheck|workspace-graph)\.mjs$/,
  /^tools\/ci\/vitest-shared\.ts$/,
];

// tools/mf imports helpers from tools/dev and wraps the root ./mf launcher.
const EXTRA_INPUTS = [
  { root: "tools/mf", match: (file) => file === "mf" || /^tools\/dev\/.*\.ts$/.test(file) },
];

const args = process.argv.slice(2);
const allowed = new Set(["--staged", "--force"]);
if (args.some((arg) => !allowed.has(arg))) {
  throw new Error("Usage: node tools/ci/typecheck.mjs [--staged] [--force]");
}
const staged = args.includes("--staged");
const force = args.includes("--force") || process.env.TSC_NO_CACHE === "1";

const graph = loadWorkspaceGraph(REPO_ROOT);
const allProjects = [...graph.projects.values()]
  .filter((project) => project.tsconfig !== null)
  .sort((a, b) => a.name.localeCompare(b.name));

let selected = allProjects;

if (staged) {
  const files = execFileSync("git", ["diff", "--cached", "--name-only", "--no-renames", "-z"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file && !DOCS_ONLY_RE.test(file));

  if (files.length === 0) {
    console.log("No staged non-documentation paths. Skipping typecheck.");
    process.exit(0);
  }

  console.log("Selecting from the Git index; project checks read the working tree.");
  const affected = affectedProjects(graph, files, {
    sharedPatterns: SHARED_CONFIG_PATTERNS,
    extraInputs: EXTRA_INPUTS,
  });
  selected = allProjects.filter((project) => affected.has(project.name));

  if (selected.length === 0) {
    console.log("No selected projects to typecheck. Skipping.");
    process.exit(0);
  }
}

mkdirSync(cacheDir, { recursive: true });

function buildInfoPath(projectName) {
  return join(cacheDir, `${projectName.replace(/^@/, "").replace(/\//g, "__")}.tsbuildinfo`);
}

function runProject(project) {
  const infoFile = buildInfoPath(project.name);
  if (force) rmSync(infoFile, { force: true });
  const tsconfigPath = join(REPO_ROOT, project.tsconfig);
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn(
      tscBin,
      ["--noEmit", "-p", tsconfigPath, "--incremental", "--tsBuildInfoFile", infoFile],
      {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.once("error", (error) => {
      resolve({ name: project.name, code: 1, output: error.message });
    });
    child.once("close", (code, signal) => {
      resolve({
        name: project.name,
        code: signal ? 1 : (code ?? 1),
        signal,
        output: Buffer.concat(chunks).toString("utf8"),
      });
    });
  });
}

const startedAt = performance.now();
const results = await Promise.all(selected.map(runProject));
const seconds = ((performance.now() - startedAt) / 1000).toFixed(2);
const failed = results.filter((result) => result.code !== 0);

if (failed.length > 0) {
  for (const result of failed) {
    const reason = result.signal ? `signal ${result.signal}` : `exit ${result.code}`;
    console.error(`\n=== FAILED: ${result.name} (${reason}) ===`);
    if (result.output.trim()) process.stderr.write(result.output);
    if (!result.output.endsWith("\n")) process.stderr.write("\n");
  }
  console.error(
    `\nTypecheck failed for ${failed.length} of ${results.length} projects in ${seconds}s (${failed.map((r) => r.name).join(", ")}).`,
  );
  process.exit(1);
}

console.log(`Typecheck passed (${results.length} projects in ${seconds}s).`);
