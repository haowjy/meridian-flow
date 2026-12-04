#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { posix as path, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const gitPaths = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
const read = (file) => readFileSync(resolve(root, file), "utf8");
const inContext = (file) => file.split("/").includes(".context");
const isGuide = (file) =>
  file.endsWith(".md") && (inContext(file) || path.basename(file) === "AGENTS.md");
const isFixture = (file) => file.startsWith("apps/server/server/domains/import/__fixtures__/");
const isSource = (file) => /\.(?:[cm]?[jt]sx?|css|html|sql|sh)$/.test(file) && !isFixture(file);

const codeSpan = /(?<![`\\])(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;
const link =
  /(?<!\\)\[[^\]]*\]\(\s*(?:<(.*?)>|((?:[^\s()]|\([^\s()]*\))+))(?:\s+["'][^"']*["'])?\s*\)/g;
const definition = /^ {0,3}\[[^\]\n]+\]:\s*(?:<(.*?)>|(\S+))/gm;
const blank = (text) => text.replace(/[^\n]/g, " ");

function prose(text) {
  let fence;
  return text
    .split("\n")
    .map((line) => {
      const marker = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
        return "";
      }
      if (marker) {
        fence = marker[1];
        return "";
      }
      return line;
    })
    .join("\n");
}

function markdown(file) {
  const raw = prose(read(file));
  const text = raw.replace(/<!--[\s\S]*?-->/g, blank);
  return { raw, text };
}

function linkMatches(text) {
  const body = text.replace(codeSpan, blank);
  return [...body.matchAll(definition), ...body.replace(definition, blank).matchAll(link)];
}

function localTarget(file, href) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return;
  const [name, fragment] = href.split("#", 2);
  const target = decodeURIComponent(name.split("?")[0]);
  return {
    file: !target
      ? file
      : path.join(target.startsWith("/") ? "." : path.dirname(file), target.replace(/^\//, "")),
    fragment: fragment && decodeURIComponent(fragment),
  };
}

function anchorIds(file) {
  const { text: body } = markdown(file);
  const ids = new Set();
  for (const [, atx, setext] of body.matchAll(
    /^ {0,3}#{1,6} +(.+)$|^([^\s#][^\n]*)\n {0,3}(?:=+|-+) *$/gm,
  )) {
    const base = (atx ?? setext)
      .replace(link, (match) => match.slice(1, match.indexOf("]")))
      .replace(/<[^>]+>/g, "")
      .replace(/ +#+ *$/, "")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_\s-]/gu, "")
      .replace(/\s/g, "-");
    let id = base;
    for (let n = 1; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
  }
  for (const [, id] of body.matchAll(/<[a-z]+\b[^>]*\b(?:id|name)=["']([^"']+)["']/gi)) ids.add(id);
  return ids;
}

function looksLikePath(value) {
  if (!/^[\w.][\w./[\]-]*$/.test(value)) return false;
  return (
    value.includes("/") ||
    /[\w-]\.(?:[cm]?[jt]sx?|md|css|html|sql|sh|json|ya?ml|toml|txt|svg|png|webp|lock)$/i.test(value)
  );
}

function check() {
  const files = new Set(
    gitPaths("ls-files", "-z").filter((file) => existsSync(resolve(root, file))),
  );
  const directories = new Set(["."]);
  for (const file of files) {
    for (let dir = path.dirname(file); !directories.has(dir); dir = path.dirname(dir))
      directories.add(dir);
  }
  const present = (file) => files.has(file) || directories.has(file.replace(/\/$/, ""));
  const symbols = new Map();
  const anchors = new Map();
  const fail = (file, line, message) => {
    process.exitCode = 1;
    console.error(`${file}:${line}: ${message}`);
  };
  for (const file of files) {
    const guide = isGuide(file);
    if (isFixture(file) || (!guide && !/^docs\/.*\.md$/.test(file))) continue;
    let pkg = path.dirname(file);
    while (pkg !== "." && !files.has(path.join(pkg, "package.json"))) pkg = path.dirname(pkg);
    const bases = [path.dirname(file), pkg, "."];
    const { raw, text } = markdown(file);
    const links = linkMatches(text);
    const issue = (index, message) => fail(file, text.slice(0, index).split("\n").length, message);
    for (const match of text.matchAll(/^(?:<<<<<<< |>>>>>>> )/gm))
      issue(match.index, "merge conflict marker");
    for (const match of links) {
      const href = match[1] ?? match[2];
      let target;
      try {
        target = localTarget(file, href);
      } catch (error) {
        if (!(error instanceof URIError)) throw error;
        issue(match.index, `invalid link: ${href}`);
        continue;
      }
      if (!target) continue;
      if (!present(target.file)) {
        issue(match.index, `broken link: ${href}`);
      } else if (target.fragment && target.file.endsWith(".md")) {
        if (!anchors.has(target.file)) anchors.set(target.file, anchorIds(target.file));
        if (!anchors.get(target.file).has(target.fragment)) {
          issue(match.index, `missing heading: ${href}`);
        }
      }
    }
    if (!guide) continue;
    const words = text.match(/\S+/g)?.length ?? 0;
    if (inContext(file) && words > 800)
      console.warn(`${file}: warning: ${words} words (aim for 800 or fewer)`);

    // The atlas checks this table's relative names against the real imports.
    const refs =
      file === ".context/system-architecture/dependencies.md"
        ? text.replace(/^\|.*$/gm, blank)
        : text;
    for (const span of refs.matchAll(codeSpan)) {
      const value = span[2].trim();
      if (/^[ \t]*<!-- context-ref: ignore -->/.test(raw.slice(span.index + span[0].length)))
        continue;
      if (looksLikePath(value)) {
        if (links.some((m) => span.index >= m.index && span.index < m.index + m[0].length))
          continue;
        if (!bases.some((base) => present(path.join(base, value))))
          issue(span.index, `missing repo path: ${value}`);
      } else if (
        /^(?:[A-Za-z_$][\w$]*\(\)|[A-Z]+[a-z][\w$]*|[a-z][\w$]*[A-Z][\w$]*)$/.test(value)
      ) {
        const name = value.replace(/\(\)$/, "");
        if (!symbols.has(name)) symbols.set(name, []);
        symbols.get(name).push([file, text.slice(0, span.index).split("\n").length, value]);
      }
    }
  }
  for (const file of files) {
    if (!symbols.size) break;
    if (!isSource(file)) continue;
    for (const match of read(file).matchAll(/[A-Za-z_$][\w$]*/g)) symbols.delete(match[0]);
  }
  for (const hits of symbols.values()) {
    for (const [file, line, value] of hits) fail(file, line, `missing source symbol: ${value}`);
  }
}

function remind() {
  const staged = new Set(
    gitPaths("diff", "--cached", "--name-only", "--no-renames", "-z").filter(isSource),
  );
  if (!staged.size) return;
  const bySource = new Map();
  for (const file of gitPaths("ls-files", "-z")) {
    if (!isGuide(file) || isFixture(file) || !existsSync(resolve(root, file))) continue;
    for (const match of linkMatches(markdown(file).text)) {
      let target;
      try {
        target = localTarget(file, match[1] ?? match[2]);
      } catch (error) {
        if (!(error instanceof URIError)) throw error;
        continue;
      }
      if (!staged.has(target?.file)) continue;
      if (!bySource.has(target.file)) bySource.set(target.file, new Set());
      bySource.get(target.file).add(file);
    }
  }
  for (const [file, guides] of bySource)
    console.log(`changed ${file}; covered by ${[...guides].join(", ")}`);
}

if (process.argv[2] === "--remind") remind();
else check();
