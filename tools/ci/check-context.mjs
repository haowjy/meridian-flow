#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix as path, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const git = (args, options) =>
  execFileSync("git", args, { cwd: root, maxBuffer: 128 * 1024 * 1024, ...options });
const gitText = (...args) => git(args, { encoding: "utf8" });
const gitPaths = (...args) =>
  gitText(...args)
    .split("\0")
    .filter(Boolean);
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

const markdown = (text) => prose(text).replace(/<!--[\s\S]*?-->/g, blank);

function linkMatches(text) {
  const body = text.replace(codeSpan, blank);
  return [...body.matchAll(definition), ...body.replace(definition, blank).matchAll(link)];
}

const docsRepoUrl =
  /^https?:\/\/github\.com\/haowjy\/meridian-flow-docs\/(?:blob|tree)\/([^/]+)\/(.+)$/;

function docsTarget(href) {
  const match = docsRepoUrl.exec(href);
  if (!match) return;
  const [, ref, rest] = match;
  const [name, fragment] = rest.split("#", 2);
  const file = path
    .normalize(decodeURIComponent(name.split("?")[0]).replace(/^\/+/, ""))
    .replace(/\/+$/, "");
  return { ref, file, fragment: fragment && decodeURIComponent(fragment) };
}

const isEphemeralDocs = (file) =>
  file === "work" || file.startsWith("work/") || file === "archive" || file.startsWith("archive/");

const isKbDocs = (file) => file === "kb" || file.startsWith("kb/");

function localDocsDir() {
  const dir =
    process.env.MERIDIAN_DOCS_DIR !== undefined
      ? process.env.MERIDIAN_DOCS_DIR
      : resolve(homedir(), ".meridian/git/haowjy-meridian-flow-docs");
  if (!dir) return;
  const full = resolve(dir);
  return existsSync(full) && statSync(full).isDirectory() ? full : undefined;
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

function anchorIds(body) {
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

function objects(refs) {
  if (!refs.length) return [];
  const buffer = git(["cat-file", "--batch", "-Z"], { input: `${refs.join("\0")}\0` });
  let offset = 0;
  return refs.map((ref) => {
    const headerEnd = buffer.indexOf(0, offset);
    const match = /^\w+ blob (\d+)$/.exec(buffer.toString("ascii", offset, headerEnd));
    const start = headerEnd + 1;
    const end = start + Number(match?.[1]);
    if (!match || buffer[end] !== 0) throw new Error(`Can't read Git blob ${ref}`);
    offset = end + 1;
    return buffer.toString("utf8", start, end);
  });
}

function snapshot(files) {
  const paths = new Set(files);
  for (const file of files) {
    for (let dir = path.dirname(file); !paths.has(dir); dir = path.dirname(dir)) paths.add(dir);
  }
  const present = (name) => paths.has(name.replace(/\/$/, ""));
  return {
    present,
    resolveCode(file, value) {
      if (value.startsWith("/") || value.startsWith("~")) return;
      let pkg = path.dirname(file);
      while (pkg !== "." && !paths.has(path.join(pkg, "package.json"))) pkg = path.dirname(pkg);
      return [path.dirname(file), pkg, "."].map((base) => path.join(base, value)).find(present);
    },
  };
}

function* references(file, text, guide) {
  for (const match of linkMatches(text)) {
    const value = match[1] ?? match[2];
    try {
      const target = localTarget(file, value);
      if (target) {
        yield { index: match.index, value, kind: "link", target };
        continue;
      }
      const docs = docsTarget(value);
      if (docs) yield { index: match.index, value, kind: "docs", target: docs };
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      yield { index: match.index, value, kind: "invalid link" };
    }
  }
  if (guide) {
    for (const match of text.matchAll(codeSpan)) {
      yield { index: match.index, value: match[2].trim(), kind: "code" };
    }
  }
}

const identifier = /[A-Za-z_$][\w$]*/g;
const symbol = /^(?:[A-Za-z_$][\w$]*\(\)|[A-Z]+[a-z][\w$]*|[a-z][\w$]*[A-Z][\w$]*)$/;

function run(staged) {
  const base = staged ? "HEAD" : gitText("merge-base", "HEAD", "origin/main").trim();
  const delta = gitPaths(
    "diff",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    "-z",
    ...(staged ? ["--cached"] : []),
    base,
    "--",
  );
  if (staged && !delta.length) return;
  // Raw diff pairs the old blob with each path, including the old endpoint of a rename.
  const changed = new Set();
  const oldSource = [];
  for (let i = 0; i < delta.length; i += 2) {
    const file = delta[i + 1];
    changed.add(file);
    const [mode, , blob] = delta[i].split(" ");
    if (mode.startsWith(":100") && isSource(file)) oldSource.push(blob);
  }

  const files = gitPaths("ls-files", "-z").filter(
    (file) => staged || existsSync(resolve(root, file)),
  );
  const now = snapshot(files);
  const before = delta.length ? snapshot(gitPaths("ls-tree", "-rz", "--name-only", base)) : now;
  const pages = files.filter(
    (file) => file.endsWith(".md") && !isFixture(file) && (!staged || isGuide(file)),
  );
  const contents = staged ? objects(pages.map((file) => `:${file}`)) : pages.map(read);
  const docsDir = staged ? undefined : localDocsDir();
  const anchors = new Map();
  const docsAnchors = new Map();
  const symbols = new Map();

  for (let page = 0; page < pages.length; page++) {
    const file = pages[page];
    const text = markdown(contents[page]);
    const covered = new Set();
    const report = (index, message) => {
      if (!staged) process.exitCode = 1;
      console.error(`${file}:${text.slice(0, index).split("\n").length}: ${message}`);
    };
    if (staged && changed.has(file) && inContext(file)) {
      const count = text.match(/\S+/g)?.length ?? 0;
      if (count > 800) console.warn(`${file}: warning: ${count} words (aim for 800 or fewer)`);
    }
    if (!staged) {
      for (const match of text.matchAll(/^(?:<<<<<<< |>>>>>>> )/gm))
        report(match.index, "merge conflict marker");
    }
    for (const { index, value, kind, target } of references(file, text, isGuide(file))) {
      if (kind === "code") {
        const current = now.resolveCode(file, value);
        const previous = before.resolveCode(file, value);
        if (!current && previous) {
          const name = value === previous ? value : `${value} (was ${previous})`;
          report(index, `reference to removed path: ${name}`);
        }
        if (staged) {
          for (const path of [current, previous]) {
            if (path && changed.has(path) && isSource(path)) covered.add(path);
          }
        }
        if (oldSource.length && symbol.test(value)) {
          const name = value.replace(/\(\)$/, "");
          if (!symbols.has(name)) symbols.set(name, []);
          symbols.get(name).push({ report, index, value });
        }
      } else if (kind === "docs") {
        if (staged) continue;
        if (isEphemeralDocs(target.file)) {
          report(index, `docs link to work/archive: ${value}`);
        } else if (docsDir && target.ref === "main" && isKbDocs(target.file)) {
          const full = resolve(docsDir, target.file);
          if (!existsSync(full)) {
            report(index, `broken docs link: ${value}`);
          } else if (target.fragment && target.file.endsWith(".md") && statSync(full).isFile()) {
            if (!docsAnchors.has(target.file))
              docsAnchors.set(target.file, anchorIds(markdown(readFileSync(full, "utf8"))));
            if (!docsAnchors.get(target.file).has(target.fragment))
              report(index, `missing docs heading: ${value}`);
          }
        }
      } else if (staged) {
        if (target && changed.has(target.file) && isSource(target.file)) covered.add(target.file);
        if (target && !now.present(target.file) && before.present(target.file)) {
          report(index, `link to removed path: ${value}`);
        }
      } else if (!target) {
        report(index, `invalid link: ${value}`);
      } else if (!now.present(target.file)) {
        report(index, `broken link: ${value}`);
      } else if (target.fragment && target.file.endsWith(".md")) {
        if (!anchors.has(target.file))
          anchors.set(target.file, anchorIds(markdown(read(target.file))));
        if (!anchors.get(target.file).has(target.fragment))
          report(index, `missing heading: ${value}`);
      }
    }
    if (covered.size) console.log(`${file} covers ${[...covered].sort().join(", ")}`);
  }

  if (!symbols.size) return;
  const removed = new Set();
  for (const source of objects([...new Set(oldSource)])) {
    for (const [name] of source.matchAll(identifier)) {
      if (symbols.has(name)) removed.add(name);
    }
  }
  if (!removed.size) return;
  const keepPresent = (sourceFiles) => {
    const stagedSources = staged ? objects(sourceFiles.map((file) => `:${file}`)) : [];
    for (let i = 0; i < sourceFiles.length && removed.size; i++) {
      const source = staged ? stagedSources[i] : read(sourceFiles[i]);
      for (const [name] of source.matchAll(identifier)) removed.delete(name);
    }
  };
  const sourceFiles = files.filter(isSource);
  keepPresent(sourceFiles.filter((file) => changed.has(file)));
  if (removed.size) keepPresent(sourceFiles.filter((file) => !changed.has(file)));
  for (const name of removed) {
    for (const { report, index, value } of symbols.get(name))
      report(index, `reference to removed source identifier: ${value}`);
  }
}

run(process.argv[2] === "--remind");
