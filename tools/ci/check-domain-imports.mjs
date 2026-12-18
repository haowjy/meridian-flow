#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const DOMAINS = "apps/server/server/domains/";
const files = execFileSync("git", ["ls-files", `${DOMAINS}**/*.ts`], { encoding: "utf8" })
  .split("\n")
  .filter(
    (file) =>
      file && !/\.test\.|__tests__|test-support|\/tests\/|fixtures/.test(file) && existsSync(file),
  );

const statement =
  /(?:import|export)(\s+type)?\s*(?:\{([^}]*)\}|\*(?:\s+as\s+\w+)?|\w+)?[^;"']*?\bfrom\s*(["'])(\.[^"']+)\3|\bimport\s*(["'])(\.[^"']+)\5|\bimport\(\s*(["'])(\.[^"']+)\7\s*\)/gs;

const problems = [];
const edges = new Map();

for (const file of files) {
  const from = file.slice(DOMAINS.length).split("/")[0];
  const source = readFileSync(file, "utf8");
  for (const match of source.matchAll(statement)) {
    const spec = match[4] ?? match[6] ?? match[8];
    const target = path.normalize(path.join(path.dirname(file), spec));
    const typeOnly =
      Boolean(match[1]) ||
      match[2]
        ?.split(",")
        .map((name) => name.trim())
        .filter(Boolean)
        .every((name) => name.startsWith("type ")) === true;
    if (target.startsWith("apps/server/server/lib/")) {
      if (!typeOnly) problems.push(`${file}: a domain value-imports lib/ (${spec})`);
      continue;
    }
    if (!target.startsWith(DOMAINS)) continue;
    const [to, ...rest] = target.slice(DOMAINS.length).split("/");
    if (to === from) continue;
    // biome.json restricts turn-graph to a listed set of files; it is reached by path on purpose.
    if (
      !/^index(\.js)?$/.test(rest.join("/")) &&
      target !== `${DOMAINS}threads/ports/turn-graph.js`
    ) {
      problems.push(`${file}: reach ${to} through ${to}/index.ts, not ${rest.join("/")}`);
    }
    if (!typeOnly) {
      if (!edges.has(from)) edges.set(from, new Map());
      edges.get(from).set(to, edges.get(from).get(to) ?? file);
    }
  }
}

const state = new Map();
const stack = [];
function visit(domain) {
  state.set(domain, "visiting");
  stack.push(domain);
  for (const [next, file] of edges.get(domain) ?? []) {
    if (state.get(next) === "visiting") {
      const cycle = [...stack.slice(stack.indexOf(next)), next].join(" -> ");
      problems.push(`domains are acyclic: ${cycle} (${domain} imports ${next} in ${file})`);
    } else if (!state.has(next)) visit(next);
  }
  stack.pop();
  state.set(domain, "done");
}
for (const domain of edges.keys()) if (!state.has(domain)) visit(domain);

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(
    `\n${problems.length} problem(s). See .context/system-architecture/dependencies.md.`,
  );
  process.exit(1);
}
console.log(`Domain imports ok: ${files.length} files, acyclic, public indexes only.`);
