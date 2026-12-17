import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

// Edges package.json does not declare, by project root so a renamed package keeps them:
// tools/dev and tools/qa import server internals, and tools/mf imports tools/dev/lib.
const EXTRA_EDGES = [
  { from: "tools/dev", to: "apps/server" },
  { from: "tools/qa", to: "apps/server" },
  { from: "tools/mf", to: "tools/dev" },
];

// Nested-workspace tools kept outside root pnpm-workspace.yaml (e.g. so workerd build scripts stay
// out of the root lockfile) that still have a tsconfig and participate in typecheck/ownership.
const EXTRA_PROJECT_ROOTS = ["tools/backup-monitor"];

function parseWorkspacePatterns(repoRoot) {
  const yamlPath = join(repoRoot, "pnpm-workspace.yaml");
  const lines = readFileSync(yamlPath, "utf8").split(/\r?\n/);
  const patterns = [];
  let inPackages = false;
  for (const line of lines) {
    if (/^packages\s*:/.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    if (/^\s*#/.test(line) || /^\s*$/.test(line)) continue;
    if (!/^\s+/.test(line)) break;
    const match = line.match(/^\s*-\s*['"]?([^'"#\s]+)['"]?/);
    if (match) patterns.push(match[1]);
  }
  if (patterns.length === 0) throw new Error(`No package patterns read from ${yamlPath}`);
  return patterns;
}

function discoverPackageRoots(repoRoot) {
  const roots = new Set();
  for (const pattern of parseWorkspacePatterns(repoRoot)) {
    const clean = pattern.replace(/\/+$/, "");
    if (clean.endsWith("/*")) {
      const parent = clean.slice(0, -2);
      const absParent = join(repoRoot, parent);
      if (!existsSync(absParent)) continue;
      for (const entry of readdirSync(absParent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const rel = posix.join(parent, entry.name);
        if (existsSync(join(repoRoot, rel, "package.json"))) {
          roots.add(rel);
        }
      }
    } else if (existsSync(join(repoRoot, clean, "package.json"))) {
      roots.add(clean);
    }
  }
  for (const rel of EXTRA_PROJECT_ROOTS) {
    if (existsSync(join(repoRoot, rel, "package.json"))) {
      roots.add(rel);
    }
  }
  return [...roots].sort();
}

function resolveTsconfig(repoRoot, root) {
  for (const candidate of ["tsconfig.typecheck.json", "tsconfig.json"]) {
    const rel = posix.join(root, candidate);
    if (existsSync(join(repoRoot, rel))) return rel;
  }
  return null;
}

export function loadWorkspaceGraph(repoRoot = REPO_ROOT) {
  const projects = new Map();
  const byRoot = new Map();

  for (const root of discoverPackageRoots(repoRoot)) {
    const pkg = JSON.parse(readFileSync(join(repoRoot, root, "package.json"), "utf8"));
    if (!pkg.name) throw new Error(`${root}/package.json has no name`);
    const rawDeps = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ]);
    const project = {
      name: pkg.name,
      root,
      tsconfig: resolveTsconfig(repoRoot, root),
      rawDeps,
      dependencies: new Set(),
    };
    projects.set(project.name, project);
    byRoot.set(root, project);
  }

  const dependents = new Map([...projects.keys()].map((name) => [name, new Set()]));

  for (const project of projects.values()) {
    for (const dep of project.rawDeps) {
      if (dep !== project.name && projects.has(dep)) {
        project.dependencies.add(dep);
      }
    }
    delete project.rawDeps;
  }

  for (const { from, to } of EXTRA_EDGES) {
    const project = byRoot.get(from);
    const target = byRoot.get(to);
    if (!project || !target)
      throw new Error(`Workspace edge ${from} -> ${to} names a missing project`);
    project.dependencies.add(target.name);
  }

  for (const project of projects.values()) {
    for (const dep of project.dependencies) {
      dependents.get(dep).add(project.name);
    }
  }

  assertAcyclicWorkspaceGraph(projects);

  return { projects, byRoot, dependents };
}

function assertAcyclicWorkspaceGraph(projects) {
  const nodes = [...projects.keys()].sort();
  const state = new Map();
  const stack = [];
  const cycles = [];

  function visit(node) {
    state.set(node, "visiting");
    stack.push(node);
    for (const next of projects.get(node)?.dependencies ?? []) {
      const nodeState = state.get(next);
      if (nodeState === "visiting") {
        cycles.push([...stack.slice(stack.indexOf(next)), next]);
      } else if (nodeState === undefined) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, "visited");
  }

  for (const node of nodes) {
    if (!state.has(node)) visit(node);
  }

  if (cycles.length > 0) {
    const details = cycles.map((cycle) => `- ${cycle.join(" -> ")}`).join("\n");
    throw new Error(`Dependency cycles detected in workspace graph:\n${details}`);
  }
}

export function ownerOfFile(graph, filePath) {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  let best = null;
  for (const project of graph.projects.values()) {
    if (
      (normalized === project.root || normalized.startsWith(`${project.root}/`)) &&
      (!best || project.root.length > best.root.length)
    ) {
      best = project;
    }
  }
  return best?.name ?? null;
}

// A file no project owns (root config, lockfile, patches, tools/release) can reach any build, so it
// selects every project.
export function affectedProjects(graph, files) {
  if (files.some((file) => ownerOfFile(graph, file) === null)) {
    return new Set(graph.projects.keys());
  }

  const affected = new Set();
  const queue = [];

  const enqueue = (name) => {
    if (name && !affected.has(name)) {
      affected.add(name);
      queue.push(name);
    }
  };

  for (const file of files) {
    enqueue(ownerOfFile(graph, file));
  }

  while (queue.length > 0) {
    const current = queue.shift();
    for (const consumer of graph.dependents.get(current) ?? []) {
      enqueue(consumer);
    }
  }

  return affected;
}
