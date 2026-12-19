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
  missingPackages: string[];
}

export type BulkReadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "missing" | "too_large" };

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function framePullApplyStdin(meta: unknown, archive?: Uint8Array): Uint8Array {
  const metaBytes = encoder.encode(JSON.stringify(meta));
  const archiveLen = archive?.byteLength ?? 0;
  const framed = new Uint8Array(4 + metaBytes.byteLength + archiveLen);
  new DataView(framed.buffer).setUint32(0, metaBytes.byteLength, false);
  framed.set(metaBytes, 4);
  if (archive && archiveLen > 0) framed.set(archive, 4 + metaBytes.byteLength);
  return framed;
}

/**
 * Single pull-apply exec: ensures `space/` exists, unpacks an optional tar(.gz) archive from
 * framed stdin (`[uint32be metaLen][JSON meta][archive]`), `lstat`s the newly unpacked paths and
 * prunes evicted inactive chat directories.
 */
export const PULL_APPLY_SCRIPT = `
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[1];
const raw = fs.readFileSync(0);
const metaLen = raw.readUInt32BE(0);
const meta = JSON.parse(raw.subarray(4, 4 + metaLen).toString("utf8"));
const archive = raw.subarray(4 + metaLen);

fs.mkdirSync(root, { recursive: true });

if (archive.length > 0) {
  const res = cp.spawnSync("tar", [meta.gzip ? "-xzf" : "-xf", "-", "-C", root], {
    input: archive,
    stdio: ["pipe", "ignore", "pipe"],
  });
  if (res.status !== 0) {
    process.stderr.write(res.stderr || "tar extract failed\\n");
    process.exit(res.status || 1);
  }
}

const out = {};
for (const rel of meta.statPaths || []) {
  try {
    const st = fs.lstatSync(path.join(root, rel), { bigint: true });
    out[rel] = st.isFile() ? [Number(st.size), st.mtimeNs.toString(), st.ino.toString()] : null;
  } catch {
    out[rel] = null;
  }
}

const workspacesDir = path.join(root, "..", "..");
for (const chatId of meta.evictChats || []) {
  if (!chatId || chatId.includes("/") || chatId === "." || chatId === "..") continue;
  try { fs.rmSync(path.join(workspacesDir, chatId), { recursive: true, force: true }); } catch {}
}

process.stdout.write(JSON.stringify(out));
`.trim();

/**
 * Runs before a pull writes anything, for files whose Space side changed. Only a file whose disk
 * stat still matches its baseline is touched, so an unsynced local edit is never lost: a file
 * removed in the Space is unlinked, and one renamed or moved there is `mv`ed (unless something
 * already sits at the new name). Removals go first so a rename can take a freed name. Answers
 * `{ tracked, removed }`: per tracked path, `false` (changed on disk) or the path the file now has,
 * and `removed`: paths actually unlinked or already missing on disk.
 */
const PULL_PREPARE_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const root = process.cwd();
const req = JSON.parse(fs.readFileSync(0, "utf8"));
const stat = (rel) => { try { return fs.lstatSync(path.join(root, rel), { bigint: true }); } catch { return null; } };
const same = (st, e) => st && st.isFile() && Number(st.size) === e.size && st.mtimeNs.toString() === e.mtimeNs && st.ino.toString() === e.ino;
const removed = [];
for (const e of req.removed) {
  const st = stat(e.path);
  if (!st) { removed.push(e.path); continue; }
  if (same(st, e)) { fs.unlinkSync(path.join(root, e.path)); removed.push(e.path); }
}
const tracked = {};
for (const e of req.tracked) {
  if (!same(stat(e.path), e)) { tracked[e.path] = false; continue; }
  if (e.to && !stat(e.to)) {
    fs.mkdirSync(path.dirname(path.join(root, e.to)), { recursive: true });
    fs.renameSync(path.join(root, e.path), path.join(root, e.to));
    tracked[e.path] = e.to;
  } else tracked[e.path] = e.path;
}
process.stdout.write(JSON.stringify({ tracked, removed }));
`.trim();

/**
 * Post-exec scan inside `space/` against tracked keys passed as a JSON array on stdin:
 * 1. Explicitly `lstat`s every tracked path, even inside ignored folders or `.flowignore`.
 * 2. Walks `space/`, skipping ignored directories/patterns ONLY for untracked paths.
 * Outputs `{ tracked: Record<string, null | "other" | [size, mtimeNs, ino]>, untracked: [rel, size, mtimeNs, ino][], missingPackages: string[] }`.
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
const trackedKeys = JSON.parse(fs.readFileSync(0, "utf8") || "[]");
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

const missingPackages = [];
const packageDirs = new Set(trackedKeys.flatMap((rel) => {
  const [agentRoot, packages, folder, file] = rel.split("/");
  return agentRoot === ${JSON.stringify(AGENTS_ROOT)} && packages === "packages" && folder && file
    ? [agentRoot + "/packages/" + folder]
    : [];
}));
for (const pkg of packageDirs) {
  try { fs.lstatSync(path.join(root, pkg)); }
  catch (err) { if (err && err.code === "ENOENT") missingPackages.push(pkg); }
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
process.stdout.write(JSON.stringify({ tracked, untracked, missingPackages }));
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

export async function preparePull(
  lease: ChatLease,
  removed: readonly StampedPath[],
  tracked: readonly (StampedPath & { to?: string })[],
  signal?: AbortSignal,
): Promise<{ tracked: Record<string, string | false>; removed: string[] }> {
  if (removed.length + tracked.length === 0) return { tracked: {}, removed: [] };
  const raw = await execNodeScript(lease, PULL_PREPARE_SCRIPT, {
    stdin: JSON.stringify({ removed, tracked }),
    signal,
  });
  return JSON.parse(raw || '{"tracked":{},"removed":[]}') as {
    tracked: Record<string, string | false>;
    removed: string[];
  };
}

export async function scanAfterExec(
  lease: ChatLease,
  trackedKeys: readonly string[],
  signal?: AbortSignal,
): Promise<AfterExecScan> {
  const stdout = await execNodeScript(lease, AFTER_EXEC_SCAN_SCRIPT, {
    stdin: JSON.stringify(trackedKeys),
    signal,
  });
  const parsed = JSON.parse(stdout || '{"tracked":{},"untracked":[],"missingPackages":[]}') as {
    tracked: Record<string, null | "other" | [number, string, string]>;
    untracked: [string, number, string, string][];
    missingPackages: string[];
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
  return { tracked, untracked, missingPackages: parsed.missingPackages };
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
