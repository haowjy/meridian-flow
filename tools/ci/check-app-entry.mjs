#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "./checks.mjs";

const APP_SRC = path.join(REPO_ROOT, "apps/app/src");

const ENTRY_FILES = [
  "routes/__root.tsx",
  "routes/_authenticated.tsx",
  "routes/_authenticated/index.tsx",
].map((rel) => path.join(APP_SRC, rel));

const FORBIDDEN_PACKAGES = [
  {
    match: (spec) => spec === "loro-crdt" || spec.startsWith("loro-crdt/"),
    label: "loro-crdt",
  },
  {
    match: (spec) => spec === "lowlight/lib/common",
    label: "lowlight/lib/common",
  },
];

const FORBIDDEN_FILES = new Map([
  [path.join(APP_SRC, "core/editor/lowlight-common.ts"), "lowlight-common"],
  [path.join(APP_SRC, "core/editor/links/editor.ts"), "core/editor/links/editor"],
  [path.join(APP_SRC, "core/transport/collab-runtime.ts"), "core/transport/collab-runtime"],
  [path.join(APP_SRC, "features/editor/EditorView.tsx"), "features/editor/EditorView"],
]);

const EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx"];

const STATIC_IMPORT_OR_EXPORT =
  /(?:^|;|\n)\s*(?:import|export)(\s+type)?\s*(?:\{([^}]*)\}|\*(?:\s+as\s+\w+)?|[\w$]+(?:\s*,\s*\{([^}]*)\})?)\s*from\s*(["'])([^"']+)\4|(?:^|;|\n)\s*import\s*(["'])([^"']+)\6/g;

// Workspace packages export their TypeScript sources, so a package that reaches `loro-crdt` is
// walked like app code instead of being trusted by name.
const WORKSPACE_EXPORTS = new Map();
for (const dir of fs.readdirSync(path.join(REPO_ROOT, "packages"))) {
  const manifest = path.join(REPO_ROOT, "packages", dir, "package.json");
  if (!fs.existsSync(manifest)) continue;
  const { name, exports } = JSON.parse(fs.readFileSync(manifest, "utf8"));
  for (const [subpath, target] of Object.entries(exports ?? {})) {
    if (typeof target === "string" && !subpath.includes("*"))
      WORKSPACE_EXPORTS.set(
        `${name}${subpath.slice(1)}`,
        path.join(REPO_ROOT, "packages", dir, target),
      );
  }
}

function resolveLocal(fromFile, specifier) {
  let base;
  if (WORKSPACE_EXPORTS.has(specifier)) {
    return WORKSPACE_EXPORTS.get(specifier);
  } else if (specifier.startsWith("@/")) {
    base = path.join(APP_SRC, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), specifier.replace(/\.js$/, ""));
  } else {
    return null;
  }

  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  for (const ext of EXTENSIONS) {
    const candidate = path.join(base, `index${ext}`);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

function staticValueSpecifiers(filePath) {
  const source = stripComments(fs.readFileSync(filePath, "utf8"));
  const specs = [];

  for (const match of source.matchAll(STATIC_IMPORT_OR_EXPORT)) {
    const typeKeyword = Boolean(match[1]);
    if (typeKeyword) continue;

    // `import { type A, type B } from "..."` with no default binding:
    const namedOnly = match[2];
    if (namedOnly !== undefined) {
      const items = namedOnly
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      if (items.length > 0 && items.every((item) => item.startsWith("type "))) continue;
    }

    const spec = match[5] ?? match[7];
    if (spec) specs.push(spec);
  }

  return specs;
}

const visited = new Set();
const violations = [];

function rel(filePath) {
  return path.relative(REPO_ROOT, filePath);
}

function walk(filePath, chain) {
  if (visited.has(filePath)) return;
  visited.add(filePath);

  for (const spec of staticValueSpecifiers(filePath)) {
    for (const rule of FORBIDDEN_PACKAGES) {
      if (rule.match(spec)) {
        violations.push({ target: rule.label, chain: [...chain, spec] });
      }
    }
    const resolved = resolveLocal(filePath, spec);
    if (!resolved) continue;
    const forbidden = FORBIDDEN_FILES.get(resolved);
    if (forbidden) {
      violations.push({ target: forbidden, chain: [...chain, rel(resolved)] });
      continue;
    }
    walk(resolved, [...chain, rel(resolved)]);
  }
}

for (const entry of ENTRY_FILES) {
  if (!fs.existsSync(entry)) {
    console.error(`App entry import-graph check: missing entry file ${rel(entry)}`);
    process.exit(1);
  }
  walk(entry, [rel(entry)]);
}

if (violations.length > 0) {
  console.error("App `/` entry static import-graph violations:");
  for (const v of violations) {
    console.error(`- reaches ${v.target}: ${v.chain.join(" -> ")}`);
  }
  process.exit(1);
}

console.log(
  `App entry import-graph check passed (${visited.size} reachable modules, 0 forbidden).`,
);
