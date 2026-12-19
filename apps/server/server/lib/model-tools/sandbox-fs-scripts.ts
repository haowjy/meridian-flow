import { AGENTS_ROOT, LEGACY_AGENTS_ROOT } from "@meridian/contracts/agents";
import type { ChatLease } from "../../domains/runtime/index.js";

const encoder = new TextEncoder();

export interface StatEntry {
  size: number;
  mtimeNs: string;
  ino: string;
}

export interface StampedPath extends StatEntry {
  path: string;
}

export type TrackedScanResult =
  | { status: "missing" }
  | { status: "other" }
  | { status: "file"; stat: StatEntry };

export interface AfterExecScan {
  tracked: Map<string, TrackedScanResult>;
  untracked: { path: string; stat: StatEntry }[];
  /** Tracked directory path -> current disk inode, or null when missing / not a directory. */
  trackedDirs: Map<string, string | null>;
  /** Every existing non-ignored directory on disk (plus existing tracked dirs) -> disk inode. */
  allDirs: Map<string, string>;
}

export type BulkReadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "missing" | "too_large" };

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function framePullApplyStdin(meta: unknown, archive: Uint8Array): Uint8Array {
  const metaBytes = encoder.encode(JSON.stringify(meta));
  const framed = new Uint8Array(4 + metaBytes.byteLength + archive.byteLength);
  new DataView(framed.buffer).setUint32(0, metaBytes.byteLength, false);
  framed.set(metaBytes, 4);
  framed.set(archive, 4 + metaBytes.byteLength);
  return framed;
}

/** Helpers both pull scripts share. `root` is `space/`; `tmp` its sibling the after-call scan never walks. */
const PULL_SCRIPT_PRELUDE = `
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[1];
const tmp = path.join(root, "..", ".pull-tmp");
const abs = (rel) => path.join(root, rel);
const lst = (full) => { try { return fs.lstatSync(full, { bigint: true }); } catch { return null; } };
const same = (st, e) => !!st && st.isFile() && Number(st.size) === e.size && st.mtimeNs.toString() === e.mtimeNs && st.ino.toString() === e.ino;
const stamp = (st) => [Number(st.size), st.mtimeNs.toString(), st.ino.toString()];
// Removes a directory holding nothing but empty directories; false when anything else is in it.
const clearEmpty = (full) => {
  for (const entry of fs.readdirSync(full, { withFileTypes: true }))
    if (!entry.isDirectory() || !clearEmpty(path.join(full, entry.name))) return false;
  fs.rmdirSync(full);
  return true;
};
const place = (from, rel) => {
  const st = lst(abs(rel));
  if (st && st.isDirectory()) clearEmpty(abs(rel));
  fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
  fs.renameSync(from, abs(rel));
};
const statDirs = (paths) => {
  const seen = new Set();
  const out = {};
  for (const rel of paths) {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (seen.has(dir)) continue;
      seen.add(dir);
      const st = lst(abs(dir));
      if (st && st.isDirectory()) out[dir] = st.ino.toString();
    }
  }
  return out;
};
fs.mkdirSync(root, { recursive: true });
`;

/**
 * Plans and applies the disk side of a pull in one exec, before anything is extracted. Input
 * (stdin JSON): `fresh` (nothing is tracked yet: start from an empty `space/`), `removed` (tracked files gone from the Space), `tracked` (tracked files whose Space
 * side changed, `to` being their Space path now), `extracts` (files new to this sandbox),
 * `evictChats`. Nothing changed on disk since its baseline, and nothing untracked, is unlinked,
 * renamed over or planned to be extracted over: a move or extract whose target meets such a path
 * (the same path, inside it, or above it) is dropped, and a dropped move's source stays put, so
 * chains settle. Whole-folder moves collapse to one directory rename; acyclic moves apply directly
 * in topological order, while only cycles (swaps/rotations) go through `.pull-tmp/` with a journal
 * so a cut-off plan recovers. Answers `{ removed, at, dirInos }`: `removed` lists paths gone from
 * disk; `at[id]` is where a tracked file now is or where an extract may land, `false` when it is
 * left alone (changed on disk) or blocked; `dirInos` maps ancestor directories to their disk inodes.
 */
const PULL_PLAN_SCRIPT = `${PULL_SCRIPT_PRELUDE}
const req = JSON.parse(fs.readFileSync(0, "utf8"));
const journal = path.join(tmp, "moves.json");
if (req.fresh) {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  fs.rmSync(tmp, { recursive: true, force: true });
} else {
  let cut = [];
  try { cut = JSON.parse(fs.readFileSync(journal, "utf8")); } catch {}
  for (const m of [...cut].sort((a, b) => b.to.length - a.to.length)) {
    const st = lst(abs(m.to));
    if (st && st.ino.toString() === m.ino && !lst(m.tmp)) fs.renameSync(abs(m.to), m.tmp);
  }
  for (const m of [...cut].sort((a, b) => a.from.length - b.from.length)) {
    if (lst(m.tmp) && !lst(abs(m.from))) place(m.tmp, m.from);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

const at = {};
const removed = [];
const unlink = [];
const reserved = new Set();
const leaving = new Set();
for (const e of req.removed) {
  const st = lst(abs(e.path));
  if (!st) removed.push(e.path);
  else if (same(st, e)) { unlink.push(e.path); leaving.add(e.path); }
  else reserved.add(e.path);
}
let moves = [];
for (const t of req.tracked) {
  const cur = lst(abs(t.path));
  if (same(cur, t)) {
    at[t.id] = t.path;
    if (t.to !== t.path) { moves.push(t); leaving.add(t.path); }
  } else if (!cur && t.to !== t.path && same(lst(abs(t.to)), t)) {
    at[t.id] = t.to;
  } else {
    at[t.id] = false;
    reserved.add(t.path);
  }
}
const meets = (a, b) => a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
const holdsStaying = (full, rel) => {
  const st = lst(full);
  if (!st) return false;
  if (!st.isDirectory()) return !leaving.has(rel);
  return fs.readdirSync(full).some((name) => holdsStaying(path.join(full, name), rel + "/" + name));
};
const occupied = (rel) => {
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) {
    const up = parts.slice(0, i).join("/");
    const st = lst(abs(up));
    if (!st) return false;
    if (!st.isDirectory()) return !leaving.has(up);
  }
  return holdsStaying(abs(rel), rel);
};
const blocked = (rel) => occupied(rel) || [...reserved].some((r) => meets(rel, r));
for (let changed = true; changed; ) {
  changed = false;
  for (const m of moves) {
    if (!blocked(m.to)) continue;
    moves = moves.filter((other) => other !== m);
    leaving.delete(m.path);
    reserved.add(m.path);
    changed = true;
    break;
  }
}
for (const x of req.extracts) at[x.id] = blocked(x.path) ? false : x.path;

for (const rel of unlink) { fs.unlinkSync(abs(rel)); removed.push(rel); }
if (moves.length > 0) {
  const moveByFrom = new Map(moves.map((m) => [m.path, m]));
  const candidatePairs = new Map();
  for (const m of moves) {
    const p = m.path.split("/");
    const q = m.to.split("/");
    while (p.length > 1 && q.length > 1 && p[p.length - 1] === q[q.length - 1]) {
      p.pop();
      q.pop();
      const src = p.join("/");
      const dst = q.join("/");
      if (src !== dst && !meets(src, dst)) candidatePairs.set(src + "\\0" + dst, [src, dst]);
    }
  }
  const dirCanMove = (src, dst) => {
    const st = lst(abs(src));
    if (!st || !st.isDirectory()) return null;
    if (occupied(dst)) return null;
    const covered = [];
    const check = (full, rel) => {
      for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
        const childRel = rel + "/" + entry.name;
        const childFull = path.join(full, entry.name);
        if (entry.isSymbolicLink()) return false;
        if (entry.isDirectory()) {
          if (!check(childFull, childRel)) return false;
        } else {
          const m = moveByFrom.get(childRel);
          if (!m || m.to !== dst + childRel.slice(src.length)) return false;
          covered.push(m);
        }
      }
      return true;
    };
    if (!check(abs(src), src) || covered.length === 0) return null;
    return { ino: st.ino.toString(), covered };
  };
  const dirOps = [];
  const coveredMoves = new Set();
  const usedDstDirs = new Set();
  for (const [src, dst] of [...candidatePairs.values()].sort((a, b) => a[0].length - b[0].length)) {
    if (dirOps.some((d) => src === d.from || src.startsWith(d.from + "/"))) continue;
    if (usedDstDirs.has(dst)) continue;
    const res = dirCanMove(src, dst);
    if (!res) continue;
    dirOps.push({ kind: "dir", from: src, to: dst, ino: res.ino, moves: res.covered });
    usedDstDirs.add(dst);
    for (const m of res.covered) coveredMoves.add(m);
  }
  const ops = [
    ...dirOps,
    ...moves
      .filter((m) => !coveredMoves.has(m))
      .map((m) => ({ kind: "file", from: m.path, to: m.to, ino: m.ino, moves: [m] })),
  ];
  const n = ops.length;
  const deps = Array.from({ length: n }, () => []);
  const inDeg = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const bi = ops[i], aj = ops[j];
      if (meets(aj.to, bi.from) || (bi.kind === "dir" && aj.to.startsWith(bi.to + "/"))) {
        deps[i].push(j);
        inDeg[j] += 1;
      }
    }
  }
  const queue = [];
  for (let i = 0; i < n; i++) if (inDeg[i] === 0) queue.push(i);
  const direct = [];
  const done = new Array(n).fill(false);
  while (queue.length > 0) {
    const i = queue.shift();
    done[i] = true;
    direct.push(ops[i]);
    for (const j of deps[i]) {
      inDeg[j] -= 1;
      if (inDeg[j] === 0) queue.push(j);
    }
  }
  for (const op of direct) place(abs(op.from), op.to);
  const cyclic = ops.filter((_, i) => !done[i]).sort((a, b) => a.to.length - b.to.length);
  if (cyclic.length > 0) {
    fs.mkdirSync(tmp, { recursive: true });
    const staged = cyclic.map((op, i) => ({
      from: op.from,
      to: op.to,
      tmp: path.join(tmp, "m" + i),
      ino: op.ino,
    }));
    fs.writeFileSync(journal, JSON.stringify(staged));
    for (const s of staged) fs.renameSync(abs(s.from), s.tmp);
    for (const s of staged) place(s.tmp, s.to);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  for (const op of ops) for (const m of op.moves) at[m.id] = m.to;
}

const workspacesDir = path.join(root, "..", "..");
for (const chatId of req.evictChats || []) {
  if (!chatId || chatId.includes("/") || chatId === "." || chatId === "..") continue;
  try { fs.rmSync(path.join(workspacesDir, chatId), { recursive: true, force: true }); } catch {}
}
const dirInos = statDirs(Object.values(at).filter((p) => typeof p === "string"));
process.stdout.write(JSON.stringify({ removed, at, dirInos }));
`.trim();

/**
 * Extracts a tar(.gz) archive from framed stdin (`[uint32be metaLen][JSON meta][archive]`) into
 * `.pull-tmp/x`, then renames each file into `space/`, so a cut-off exec never leaves a partial file
 * there. A file goes in only if its target still holds what the plan saw (`expect`: the tracked
 * file's stamp, or nothing), so a write since the plan, such as a detached task's, stays. Answers
 * `{ placed: { [path]: [size, mtimeNs, ino] | null }, dirInos }`.
 */
const PULL_APPLY_SCRIPT = `${PULL_SCRIPT_PRELUDE}
const cp = require("node:child_process");
const raw = fs.readFileSync(0);
const metaLen = raw.readUInt32BE(0);
const meta = JSON.parse(raw.subarray(4, 4 + metaLen).toString("utf8"));
const x = path.join(tmp, "x");
fs.rmSync(x, { recursive: true, force: true });
fs.mkdirSync(x, { recursive: true });
const res = cp.spawnSync("tar", [meta.gzip ? "-xzf" : "-xf", "-", "-C", x], {
  input: raw.subarray(4 + metaLen),
  stdio: ["pipe", "ignore", "pipe"],
});
if (res.status !== 0) {
  process.stderr.write(res.stderr || "tar extract failed\\n");
  process.exit(res.status || 1);
}
const out = {};
for (const f of meta.files) {
  out[f.path] = null;
  try {
    const st = lst(abs(f.path));
    if (f.expect ? !same(st, f.expect) : st && !st.isDirectory()) continue;
    place(path.join(x, f.path), f.path);
    out[f.path] = stamp(lst(abs(f.path)));
  } catch {}
}
fs.rmSync(x, { recursive: true, force: true });
const dirInos = statDirs(Object.keys(out).filter((p) => out[p] !== null));
process.stdout.write(JSON.stringify({ placed: out, dirInos }));
`.trim();

/**
 * Post-exec scan inside `space/` against `{ files, dirs }` passed as JSON on stdin:
 * 1. Explicitly `lstat`s every tracked file and tracked directory, even inside ignored folders or `.flowignore`.
 * 2. Walks `space/`, skipping ignored directories/patterns ONLY for untracked paths, recording
 *    every visited directory's inode as well as every untracked file.
 * Outputs `{ tracked, untracked, trackedDirs, dirs }`.
 */
const AFTER_EXEC_SCAN_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const IGNORED_NAMES = new Set([
  ".git", "node_modules", "target", ".venv", "dist", "build", "__pycache__",
  ".cache", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".npm", ".pnpm-store",
  ".yarn", ".next", ".turbo", ".parcel-cache", ".tox", ".eggs", ".DS_Store",
  ".comments"
]);
function loadFlowIgnore(root) {
  let raw = "";
  try { raw = fs.readFileSync(path.join(root, ".flowignore"), "utf8"); } catch { return []; }
  const rules = [];
  for (const line of raw.split(/\\r?\\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const dirOnly = trimmed.endsWith("/");
    const clean = trimmed.replace(/^\\/+/, "").replace(/\\/+$/, "");
    if (!clean) continue;
    const hasSlash = clean.includes("/");
    const escaped = clean.replace(/[.+^\${}()|[\\]\\\\]/g, "\\\\$&").replace(/\\*/g, "[^/]*").replace(/\\?/g, "[^/]");
    rules.push({ dirOnly, hasSlash, re: new RegExp("^" + escaped + "$") });
  }
  return rules;
}
const root = process.cwd();
const req = JSON.parse(fs.readFileSync(0, "utf8") || '{"files":[],"dirs":[]}');
const trackedKeys = req.files || [];
const trackedDirKeys = req.dirs || [];
const trackedSet = new Set(trackedKeys);
const tracked = {};
for (const rel of trackedKeys) {
  try {
    const st = fs.lstatSync(path.join(root, rel), { bigint: true });
    if (st.isFile()) {
      tracked[rel] = [Number(st.size), st.mtimeNs.toString(), st.ino.toString()];
    } else {
      tracked[rel] = "other";
    }
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
      tracked[rel] = null;
    } else {
      tracked[rel] = "other";
    }
  }
}
const trackedDirs = {};
const dirs = {};
for (const dir of trackedDirKeys) {
  try {
    const st = fs.lstatSync(path.join(root, dir), { bigint: true });
    if (st.isDirectory()) {
      const ino = st.ino.toString();
      trackedDirs[dir] = ino;
      dirs[dir] = ino;
    } else {
      trackedDirs[dir] = null;
    }
  } catch {
    trackedDirs[dir] = null;
  }
}
const rules = loadFlowIgnore(root);
const agentRoots = new Set(${JSON.stringify([AGENTS_ROOT, LEGACY_AGENTS_ROOT])});
function isIgnored(rel, name, isDir) {
  if (IGNORED_NAMES.has(name)) return true;
  const agentRoot = rel === name && agentRoots.has(name);
  if (isDir && name.startsWith(".") && !agentRoot && name !== ".context" && name !== ".meridian") return true;
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue;
    if (r.hasSlash ? r.re.test(rel) : r.re.test(name)) return true;
  }
  return false;
}
const untracked = [];
function walk(dir, prefix) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const name = entry.name;
    const rel = prefix ? prefix + "/" + name : name;
    const full = path.join(dir, name);
    if (entry.isSymbolicLink()) continue;
    const isDir = entry.isDirectory();
    if (isIgnored(rel, name, isDir)) continue;
    if (isDir) {
      try {
        const st = fs.lstatSync(full, { bigint: true });
        if (st.isDirectory()) dirs[rel] = st.ino.toString();
      } catch {}
      walk(full, rel);
    } else if (entry.isFile() && !trackedSet.has(rel)) {
      try {
        const st = fs.lstatSync(full, { bigint: true });
        untracked.push([rel, Number(st.size), st.mtimeNs.toString(), st.ino.toString()]);
      } catch {}
    }
  }
}
walk(root, "");
process.stdout.write(JSON.stringify({ tracked, untracked, trackedDirs, dirs }));
`.trim();

/**
 * Reads every changed file in one exec (JSON `{ paths, maxBytes }` on stdin) and emits one NDJSON
 * record per file so bulk outputs never pay one WebSocket exec per file.
 */
const BULK_READ_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const root = process.cwd();
const req = JSON.parse(fs.readFileSync(0, "utf8") || '{"paths":[],"maxBytes":0}');
const maxBytes = req.maxBytes || 0;
for (const rel of req.paths || []) {
  try {
    const full = path.join(root, rel);
    const st = fs.lstatSync(full);
    if (!st.isFile()) {
      process.stdout.write(JSON.stringify({ p: rel, ok: false, r: "missing" }) + "\\n");
      continue;
    }
    if (st.size > maxBytes) {
      process.stdout.write(JSON.stringify({ p: rel, ok: false, r: "too_large" }) + "\\n");
      continue;
    }
    const data = fs.readFileSync(full);
    if (data.byteLength > maxBytes) {
      process.stdout.write(JSON.stringify({ p: rel, ok: false, r: "too_large" }) + "\\n");
      continue;
    }
    process.stdout.write(JSON.stringify({ p: rel, ok: true, d: data.toString("base64") }) + "\\n");
  } catch {
    process.stdout.write(JSON.stringify({ p: rel, ok: false, r: "missing" }) + "\\n");
  }
}
`.trim();

export async function execNodeScript(
  lease: ChatLease,
  script: string,
  options: {
    cd?: boolean;
    args?: readonly string[];
    stdin?: string | Uint8Array;
    timeoutSeconds?: number;
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  const { cd = true, args = [], stdin, timeoutSeconds = 30, signal } = options;
  const argSuffix = args.map((a) => ` ${shellQuote(a)}`).join("");
  const nodeCmd = `node -e ${shellQuote(script)} --${argSuffix}`;
  const command = cd ? `cd ${shellQuote(lease.cwd)} && ${nodeCmd}` : nodeCmd;
  let stdout = "";
  let stderr = "";
  let exitCode = 1;
  for await (const chunk of lease.sandbox.exec(
    {
      command,
      timeoutSeconds,
      ...(stdin !== undefined ? { stdin } : {}),
    },
    signal,
  )) {
    if (chunk.type === "stdout") stdout += chunk.data;
    else if (chunk.type === "stderr") stderr += chunk.data;
    else if (chunk.type === "exit") exitCode = chunk.code;
  }
  if (exitCode !== 0) {
    throw new Error(`Sandbox sync helper failed (exit ${exitCode}): ${stderr.trim()}`);
  }
  return stdout;
}

export interface PullPlan {
  fresh: boolean;
  removed: readonly StampedPath[];
  tracked: readonly (StampedPath & { id: string; to: string })[];
  extracts: readonly { id: string; path: string }[];
  evictChats: readonly string[];
}

export async function planPull(
  lease: ChatLease,
  plan: PullPlan,
  signal?: AbortSignal,
): Promise<{
  removed: string[];
  at: Record<string, string | false>;
  dirInos: Record<string, string>;
}> {
  const raw = await execNodeScript(lease, PULL_PLAN_SCRIPT, {
    cd: false,
    args: [lease.cwd],
    stdin: JSON.stringify(plan),
    signal,
  });
  return JSON.parse(raw) as {
    removed: string[];
    at: Record<string, string | false>;
    dirInos: Record<string, string>;
  };
}

/** Places pulled files; answers each one's disk stamp (or null) and parent directory inodes. */
export async function applyPull(
  lease: ChatLease,
  files: readonly { path: string; expect?: StampedPath }[],
  archive: { gzip: boolean; bytes: Uint8Array },
  signal?: AbortSignal,
): Promise<{
  placed: Record<string, [number, string, string] | null>;
  dirInos: Record<string, string>;
}> {
  const raw = await execNodeScript(lease, PULL_APPLY_SCRIPT, {
    cd: false,
    args: [lease.cwd],
    stdin: framePullApplyStdin({ gzip: archive.gzip, files }, archive.bytes),
    timeoutSeconds: 60,
    signal,
  });
  return JSON.parse(raw) as {
    placed: Record<string, [number, string, string] | null>;
    dirInos: Record<string, string>;
  };
}

export async function scanAfterExec(
  lease: ChatLease,
  trackedKeys: readonly string[],
  trackedDirs: readonly string[],
  signal?: AbortSignal,
): Promise<AfterExecScan> {
  const stdout = await execNodeScript(lease, AFTER_EXEC_SCAN_SCRIPT, {
    stdin: JSON.stringify({ files: trackedKeys, dirs: trackedDirs }),
    signal,
  });
  const parsed = JSON.parse(
    stdout || '{"tracked":{},"untracked":[],"trackedDirs":{},"dirs":{}}',
  ) as {
    tracked: Record<string, null | "other" | [number, string, string]>;
    untracked: [string, number, string, string][];
    trackedDirs: Record<string, string | null>;
    dirs: Record<string, string>;
  };
  const tracked = new Map<string, TrackedScanResult>();
  for (const [rel, value] of Object.entries(parsed.tracked)) {
    if (value === null) {
      tracked.set(rel, { status: "missing" });
    } else if (value === "other") {
      tracked.set(rel, { status: "other" });
    } else {
      tracked.set(rel, {
        status: "file",
        stat: { size: value[0], mtimeNs: value[1], ino: value[2] },
      });
    }
  }
  const untracked = parsed.untracked.map(([path, size, mtimeNs, ino]) => ({
    path,
    stat: { size, mtimeNs, ino },
  }));
  return {
    tracked,
    untracked,
    trackedDirs: new Map(Object.entries(parsed.trackedDirs)),
    allDirs: new Map(Object.entries(parsed.dirs)),
  };
}

export async function bulkReadSandboxFiles(
  lease: ChatLease,
  relPaths: readonly string[],
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Map<string, BulkReadResult>> {
  const results = new Map<string, BulkReadResult>();
  if (relPaths.length === 0) return results;
  const stdout = await execNodeScript(lease, BULK_READ_SCRIPT, {
    stdin: JSON.stringify({ paths: relPaths, maxBytes }),
    timeoutSeconds: 60,
    signal,
  });
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const item = JSON.parse(line) as
      | { p: string; ok: true; d: string }
      | { p: string; ok: false; r: "missing" | "too_large" };
    if (item.ok) {
      const buf = Buffer.from(item.d, "base64");
      results.set(item.p, {
        ok: true,
        bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      });
    } else {
      results.set(item.p, { ok: false, reason: item.r });
    }
  }
  return results;
}
