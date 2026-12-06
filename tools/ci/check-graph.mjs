#!/usr/bin/env node
import { loadWorkspaceGraph, REPO_ROOT } from "./workspace-graph.mjs";

const { projects } = loadWorkspaceGraph(REPO_ROOT);
const nodes = [...projects.keys()].sort();

if (nodes.length === 0) {
  console.log("Workspace graph check skipped: no projects discovered yet.");
  process.exit(0);
}

const state = new Map();
const stack = [];
const cycles = [];

function visit(node) {
  state.set(node, "visiting");
  stack.push(node);

  for (const next of projects.get(node)?.dependencies ?? []) {
    const nodeState = state.get(next);
    if (nodeState === "visiting") {
      const start = stack.indexOf(next);
      cycles.push([...stack.slice(start), next]);
      continue;
    }

    if (nodeState === undefined) {
      visit(next);
    }
  }

  stack.pop();
  state.set(node, "visited");
}

for (const node of nodes) {
  if (!state.has(node)) {
    visit(node);
  }
}

if (cycles.length > 0) {
  console.error("Dependency cycles detected in workspace graph:");
  for (const cycle of cycles) {
    console.error(`- ${cycle.join(" -> ")}`);
  }
  process.exit(1);
}

console.log(`Workspace graph check passed (${nodes.length} projects, no cycles).`);
