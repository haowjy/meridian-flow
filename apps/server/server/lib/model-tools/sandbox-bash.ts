import { createHash, randomUUID } from "node:crypto";
import type { LinkShowing, ObservationFrontier } from "@meridian/agent-edit/integration";
import type { DocumentId, ProjectId, ThreadId, TurnId, UserId } from "@meridian/contracts";
import { isReservedCommentPath } from "@meridian/contracts/address";
import { AGENTS_ROOT, LEGACY_AGENTS_ROOT } from "@meridian/contracts/agents";
import {
  type DocumentFileType,
  documentFileTypeFor,
  entrySegment,
  fileKindOf,
  idHex,
  readSegment,
  sourceAddress,
  splitExtension,
  storedExtensionMime,
  textEncodingOf,
} from "@meridian/contracts/protocol";
import type { BashFileChange } from "@meridian/contracts/threads";
import { ROOT, segmentOf, type TreeNode } from "@meridian/project-tree";
import { type Sandbox, SandboxEndedError } from "@meridian-flow/runtime/sandbox";
import { joinPath } from "../../domains/context/index.js";
import { normalizeMime, sniffMime } from "../../domains/file-intake/mime.js";
import { isFileAccessDenied, runWithEditGrants } from "../../domains/file-policy/index.js";
import type {
  ChatLease,
  SandboxTaskSyncOutcome,
  ToolHandlerContext,
} from "../../domains/runtime/index.js";
import {
  createObjectStorageUrl,
  objectStoreKeyFromStorageUrl,
} from "../../domains/storage/index.js";
import { threadContainerTarget } from "../file-targets.js";
import { type Base, flush, mergedEvidence, shownInCall } from "./bash-flush.js";
import { createWriteHandler, resolveDocumentAddress } from "./document-tools.js";
import { documentGrant } from "./file-access.js";
import type { FlowPlan } from "./mini-bash-fs.js";
import { readDocument } from "./read-document.js";
import { areaOfPath } from "./shown-paths.js";
import { packTar, packTarGz, type TarEntry } from "./tar-gz.js";
import {
  isToolError,
  resolveToolCall,
  type ToolCall,
  type ToolWiringDeps,
  toolError,
} from "./tool-context.js";

const MAX_CHANGED_FILES = 500;
const MAX_BATCH_BYTES = 100 * 1024 * 1024;
const MAX_CHAT_WORKSPACES = 10;
const PULL_READ_CONCURRENCY = 16;
const PULL_BATCH_BYTES = 32 * 1024 * 1024;
const PULL_UNKNOWN_SIZE_BYTES = 64 * 1024;

const encoder = new TextEncoder();
// A text file round-trips byte for byte, so a leading byte-order mark stays in its text.
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

/** A prose document is spelled with `.md` on disk, as export spells it; other kinds keep their name. */
function diskNameOf(name: string, prose: boolean): string {
  return prose && !/\.md$/i.test(name) ? `${name}.md` : name;
}

/**
 * Disk names for one folder's entries, from the tree alone so every sandbox spells them alike.
 * A twin's `~id` is dropped unless two entries would share a disk name: prose `report` is
 * `report.md`, so a text twin `report` keeps its plain name and the program that wrote it finds it.
 * Any collision that survives keeping Space segments (e.g. prose `report` beside a literal entry
 * `report.md`, or root `AGENTS` beside `AGENTS.md`) is broken uniformly by appending each entry's
 * id prefix before `.md`.
 */
function diskNamesOf(
  entries: readonly { segment: string; id: string | undefined; prose: boolean }[],
): string[] {
  const baseNames = entries.map(({ segment, id }) => {
    const { name, suffix } = readSegment(segment);
    // A literal name may end in `~abcd`: only a suffix naming this entry's id is a twin's.
    const bare = suffix !== undefined && id !== undefined && idHex(id).startsWith(suffix);
    return bare ? name : segment;
  });
  const countOf = (list: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const name of list) counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts;
  };
  let names = entries.map(({ prose }, i) => diskNameOf(baseNames[i] as string, prose));
  let counts = countOf(names);
  names = entries.map(({ segment, prose }, i) =>
    (counts.get(names[i] as string) ?? 0) > 1 ? diskNameOf(segment, prose) : (names[i] as string),
  );
  for (let width = 4; width <= 32; width += 4) {
    counts = countOf(names);
    let collided = false;
    names = entries.map(({ id, prose }, i) => {
      const current = names[i] as string;
      if ((counts.get(current) ?? 0) <= 1) return current;
      collided = true;
      const hex = id !== undefined ? idHex(id).slice(0, width) : String(i);
      return diskNameOf(entrySegment(baseNames[i] as string, hex), prose);
    });
    if (!collided) break;
  }
  return names;
}

interface ManifestEntry {
  /** Where the file sits on disk, relative to `space/`. */
  diskPath: string;
  /** The Space path this disk file stands for (a prose document's has no `.md`). */
  address: string;
  kind: "text" | "binary";
  baseFrontier?: ObservationFrontier;
  showing?: LinkShowing;
  updatedAt?: string;
  storageUrl?: string;
  /** SHA-256 of the bytes on disk as of this entry. */
  hash: string;
  size: number;
  mtimeNs: string;
  ino: string;
}

interface ChatSyncState {
  /** True once `/workspaces/<chatId>/space` has been ensured on this sandbox. */
  initialized: boolean;
  /** Keyed by document id, so a file the Space renames or moves keeps its entry. */
  entries: Map<string, ManifestEntry>;
}

/**
 * Per-sandbox, per-chat sync state kept in server memory. Because sandboxes are disposable and
 * never outlive the server process (reaped at boot, destroyed on idle/invalidate/close), keying
 * by `Sandbox` object identity guarantees every fresh sandbox starts with an empty baseline.
 */
const sandboxSyncStates = new WeakMap<Sandbox, Map<string, ChatSyncState>>();

function touchChatSyncState(
  sandbox: Sandbox,
  chatId: string,
): { state: ChatSyncState; chats: Map<string, ChatSyncState> } {
  let chats = sandboxSyncStates.get(sandbox);
  if (!chats) {
    chats = new Map();
    sandboxSyncStates.set(sandbox, chats);
  }
  const existing = chats.get(chatId);
  if (existing) {
    // Re-insert at the end to maintain LRU order.
    chats.delete(chatId);
    chats.set(chatId, existing);
    return { state: existing, chats };
  }
  const created: ChatSyncState = { initialized: false, entries: new Map() };
  chats.set(chatId, created);
  return { state: created, chats };
}

function selectEvictedChats(
  chats: Map<string, ChatSyncState>,
  activeChatIds: ReadonlySet<string>,
): string[] {
  if (chats.size <= MAX_CHAT_WORKSPACES) return [];
  let excess = chats.size - MAX_CHAT_WORKSPACES;
  const evicted: string[] = [];
  for (const chatId of chats.keys()) {
    if (excess <= 0) break;
    if (activeChatIds.has(chatId)) continue;
    evicted.push(chatId);
    excess -= 1;
  }
  return evicted;
}

function framePullApplyStdin(meta: unknown, archive?: Uint8Array): Uint8Array {
  const metaBytes = encoder.encode(JSON.stringify(meta));
  const archiveLen = archive?.byteLength ?? 0;
  const framed = new Uint8Array(4 + metaBytes.byteLength + archiveLen);
  new DataView(framed.buffer).setUint32(0, metaBytes.byteLength, false);
  framed.set(metaBytes, 4);
  if (archive && archiveLen > 0) framed.set(archive, 4 + metaBytes.byteLength);
  return framed;
}

interface StatEntry {
  size: number;
  mtimeNs: string;
  ino: string;
}

type TrackedScanResult =
  | { status: "missing" }
  | { status: "other" }
  | { status: "file"; stat: StatEntry };

interface AfterExecScan {
  tracked: Map<string, TrackedScanResult>;
  untracked: { path: string; stat: StatEntry }[];
  missingPackages: string[];
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Single pull-apply exec: ensures `space/` exists, unpacks an optional tar(.gz) archive from
 * framed stdin (`[uint32be metaLen][JSON meta][archive]`), `lstat`s the newly unpacked paths and
 * prunes evicted inactive chat directories.
 */
const PULL_APPLY_SCRIPT = `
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
 * already sits at the new name). Removals go first so a rename can take a freed name. Answers, per
 * tracked path, `false` (changed on disk) or the path the file now has.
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

async function execNodeScript(
  lease: ChatLease,
  script: string,
  opts: {
    stdin?: string | Uint8Array;
    cd?: boolean;
    args?: readonly string[];
    timeoutSeconds?: number;
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  const { stdin, cd = true, args = [], timeoutSeconds = 15, signal } = opts;
  const argPart = args.map((value) => ` ${shellQuote(value)}`).join("");
  const command = cd
    ? `cd ${shellQuote(lease.cwd)} && node -e ${shellQuote(script)}${argPart}`
    : `node -e ${shellQuote(script)}${argPart}`;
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

interface StampedPath extends StatEntry {
  path: string;
}

async function preparePull(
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

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const stamp = (entry: ManifestEntry): StampedPath => ({
  path: entry.diskPath,
  size: entry.size,
  mtimeNs: entry.mtimeNs,
  ino: entry.ino,
});

function baseOf(entry: ManifestEntry): Base | undefined {
  if (!entry.baseFrontier && !entry.showing) return undefined;
  return {
    ...(entry.baseFrontier ? { frontier: entry.baseFrontier } : {}),
    ...(entry.showing ? { showing: entry.showing } : {}),
  };
}

async function scanAfterExec(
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

type BulkReadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "missing" | "too_large" };

async function bulkReadSandboxFiles(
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

function topLevelFolder(path: string): string {
  const slash = path.indexOf("/");
  return slash === -1 ? "." : path.slice(0, slash);
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function largestTopLevelFolder(
  changed: readonly { path: string; size: number }[],
  deleted: readonly string[],
): string {
  const counts = new Map<string, { files: number; bytes: number }>();
  for (const item of changed) {
    const folder = topLevelFolder(item.path);
    const prev = counts.get(folder) ?? { files: 0, bytes: 0 };
    prev.files += 1;
    prev.bytes += item.size;
    counts.set(folder, prev);
  }
  for (const path of deleted) {
    const folder = topLevelFolder(path);
    const prev = counts.get(folder) ?? { files: 0, bytes: 0 };
    prev.files += 1;
    counts.set(folder, prev);
  }
  let best = ".";
  let bestScore = -1;
  for (const [folder, stats] of counts) {
    const score = stats.files * 1024 * 1024 + stats.bytes;
    if (score > bestScore) {
      bestScore = score;
      best = folder;
    }
  }
  return best;
}

function* batchBySize<T extends { sizeBytes?: number }>(items: readonly T[]): Generator<T[]> {
  let batch: T[] = [];
  let batchBytes = 0;
  for (const item of items) {
    const size = item.sizeBytes ?? PULL_UNKNOWN_SIZE_BYTES;
    if (batch.length > 0 && batchBytes + size > PULL_BATCH_BYTES) {
      yield batch;
      batch = [];
      batchBytes = 0;
    }
    batch.push(item);
    batchBytes += size;
  }
  if (batch.length > 0) yield batch;
}

async function pullSpaceIntoSandbox(
  deps: ToolWiringDeps,
  call: ToolCall,
  ctx: ToolHandlerContext,
  lease: ChatLease,
  chatId: ThreadId,
  bases: Map<string, Base>,
): Promise<{ unread: string } | undefined> {
  const { port } = call.context;
  const { principal } = call;
  const { state, chats } = touchChatSyncState(lease.sandbox, chatId);
  const seen = new Set<string>();

  interface PullCandidate {
    documentId: DocumentId;
    address: string;
    /** Where the file is on disk now: its baseline path until a rename lands. */
    diskPath: string;
    /** The spelling the Space gives it, when that differs from the disk's. */
    renameTo?: string;
    editable: boolean;
    /** False when only the name changed, so there is nothing to read. */
    contentChanged: boolean;
    updatedAt?: string;
    sizeBytes?: number;
    prev?: ManifestEntry;
  }
  const candidates: PullCandidate[] = [];

  /** False when a folder couldn't be listed: its files would read as removed from the Space. */
  async function walkSpace(address: string, diskDir: string): Promise<boolean> {
    const listed = await port.list(address === "" ? "/" : address);
    if (!listed.ok) return false;

    const entries = listed.value.entries.filter((entry) => !isReservedCommentPath(entry.uri));
    const fileIds = entries.flatMap((entry) =>
      entry.kind === "file" && entry.documentId ? [entry.documentId as DocumentId] : [],
    );
    const access =
      fileIds.length > 0
        ? await deps.fileAccess.listAccess(principal, fileIds)
        : new Map<DocumentId, { level: string }>();

    const named = entries.flatMap((entry) => {
      const uri = entry.uri.replace(/\/$/, "");
      const segment = uri.slice(uri.lastIndexOf("/") + 1);
      if (!segment) return [];
      const prose = entry.kind === "file" && entry.editable && entry.schemaType === "document";
      return [{ entry, segment, prose, id: entry.documentId ?? entry.folderId }];
    });
    const diskNames = diskNamesOf(named);

    for (const [i, { entry, segment }] of named.entries()) {
      const relPath =
        address === "" || address.endsWith("/") ? `${address}${segment}` : `${address}/${segment}`;
      const diskPath = diskDir === "" ? diskNames[i] : `${diskDir}/${diskNames[i]}`;

      if (entry.kind === "directory") {
        if (!(await walkSpace(relPath, diskPath))) return false;
        continue;
      }

      const documentId = entry.documentId as DocumentId | undefined;
      if (!documentId || !access.get(documentId)?.level) continue;
      seen.add(documentId);
      const editable = Boolean(entry.editable);
      const prev = state.entries.get(documentId);
      const sameVersion =
        prev !== undefined &&
        prev.kind === (editable ? "text" : "binary") &&
        (editable
          ? entry.updatedAt !== undefined && prev.updatedAt === entry.updatedAt
          : !entry.editable &&
            entry.storageUrl !== undefined &&
            prev.storageUrl === entry.storageUrl);
      const renamed = prev !== undefined && prev.diskPath !== diskPath;
      if (sameVersion && !renamed) continue;

      candidates.push({
        documentId,
        address: relPath,
        diskPath: prev?.diskPath ?? diskPath,
        ...(renamed ? { renameTo: diskPath } : {}),
        editable,
        contentChanged: !sameVersion,
        ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
        ...(entry.sizeBytes !== undefined ? { sizeBytes: entry.sizeBytes } : {}),
        ...(prev ? { prev } : {}),
      });
    }
    return true;
  }

  if (!(await walkSpace("", ""))) return { unread: "The Space couldn't be read, so nothing ran." };

  const removedFromSpace = [...state.entries].filter(([documentId]) => !seen.has(documentId));

  const activeSet = new Set([chatId, ...lease.activeChatIds()]);
  const evictChats = selectEvictedChats(chats, activeSet);

  // Fast path: warm sandbox with nothing changed in Space, nothing removed, and no LRU eviction.
  if (
    state.initialized &&
    candidates.length === 0 &&
    removedFromSpace.length === 0 &&
    evictChats.length === 0
  ) {
    return;
  }

  const prepared = await preparePull(
    lease,
    removedFromSpace.map(([, entry]) => stamp(entry)),
    candidates.flatMap(({ prev, renameTo }) =>
      prev ? [{ ...stamp(prev), ...(renameTo ? { to: renameTo } : {}) }] : [],
    ),
    ctx.signal,
  );
  const removedPaths = new Set(prepared.removed);
  for (const [documentId, entry] of removedFromSpace) {
    if (removedPaths.has(entry.diskPath)) state.entries.delete(documentId);
  }

  const toPull: PullCandidate[] = [];
  for (const candidate of candidates) {
    const { prev } = candidate;
    if (prev) {
      const at = prepared.tracked[prev.diskPath];
      if (at === false || at === undefined) {
        // Keep the unsynced local change and its base, so the next push merges against it.
        const base = baseOf(prev);
        if (base) bases.set(candidate.documentId, base);
        continue;
      }
      prev.diskPath = at;
      prev.address = candidate.address;
      candidate.diskPath = at;
    }
    if (candidate.contentChanged) toPull.push(candidate);
  }

  interface FetchedFile {
    documentId: DocumentId;
    /** Absent when the disk already holds these bytes: nothing is rewritten. */
    bytes?: Uint8Array;
    base?: Base;
    manifestEntry: ManifestEntry;
  }

  async function fetchCandidate(candidate: PullCandidate): Promise<FetchedFile | null> {
    const { address, diskPath, documentId, prev } = candidate;
    const stat = { size: prev?.size ?? 0, mtimeNs: prev?.mtimeNs ?? "0", ino: prev?.ino ?? "0" };
    const updatedAt = candidate.updatedAt !== undefined ? { updatedAt: candidate.updatedAt } : {};
    if (candidate.editable) {
      const resolved = await resolveDocumentAddress(call.context, "read", address);
      if (isToolError(resolved)) return null;
      const grant = await documentGrant(deps, principal, "read", resolved, "read");
      if (isToolError(grant)) return null;
      const outcome = await readDocument(deps, grant, resolved, { hostRead: "text" }, ctx);
      if (outcome.isError || outcome.text === undefined) return null;

      const bytes = encoder.encode(outcome.text);
      const hash = sha256(bytes);
      const base: Base = {
        ...(outcome.frontier ? { frontier: outcome.frontier } : {}),
        ...(outcome.showing ? { showing: outcome.showing } : {}),
      };
      return {
        documentId,
        ...(prev?.kind === "text" && prev.hash === hash ? {} : { bytes }),
        ...(base.frontier || base.showing ? { base } : {}),
        manifestEntry: {
          diskPath,
          address,
          kind: "text",
          ...(outcome.frontier ? { baseFrontier: outcome.frontier } : {}),
          ...(outcome.showing ? { showing: outcome.showing } : {}),
          ...updatedAt,
          hash,
          ...stat,
        },
      };
    }

    const ref = await port.stat(address);
    if (!ref.ok || ref.value.kind !== "binary") return null;
    const storageUrl = ref.value.storageUrl;
    const kept = prev?.kind === "binary" ? prev : undefined;
    if (kept?.storageUrl === storageUrl)
      return { documentId, manifestEntry: { ...kept, address, storageUrl, ...updatedAt } };
    const key = objectStoreKeyFromStorageUrl(storageUrl);
    if (!key) return null;
    const stored = await deps.objectStore.get(key);
    if (!stored.ok) return null;
    const hash = sha256(stored.value.bytes);
    return {
      documentId,
      ...(kept?.hash === hash ? {} : { bytes: stored.value.bytes }),
      manifestEntry: { diskPath, address, kind: "binary", storageUrl, ...updatedAt, hash, ...stat },
    };
  }

  // Batches bound server memory: a Space's binaries can far exceed what one archive should hold.
  const batches = [...batchBySize(toPull)];
  for (const batch of batches) {
    const fetched = new Array<FetchedFile | null>(batch.length).fill(null);
    let nextIndex = 0;
    await Promise.all(
      Array.from({ length: Math.min(PULL_READ_CONCURRENCY, batch.length) }, async () => {
        while (nextIndex < batch.length) {
          const index = nextIndex;
          nextIndex += 1;
          ctx.signal.throwIfAborted();
          const candidate = batch[index];
          if (candidate) fetched[index] = await fetchCandidate(candidate);
        }
      }),
    );

    const landedFiles = fetched.filter((item): item is FetchedFile => item !== null);
    const written = landedFiles.filter((item) => item.bytes !== undefined);
    if (written.length > 0) {
      // Skip gzip on binary-only batches (MP3/PNG/PDF/EPUB are already compressed).
      const useGzip = written.some((item) => item.manifestEntry.kind === "text");
      const tarEntries = written.map(
        (item): TarEntry => ({
          path: item.manifestEntry.diskPath,
          bytes: item.bytes as Uint8Array,
        }),
      );
      const archive = useGzip ? await packTarGz(tarEntries) : packTar(tarEntries);
      const rawStats = await execNodeScript(lease, PULL_APPLY_SCRIPT, {
        cd: false,
        args: [lease.cwd],
        stdin: framePullApplyStdin(
          { gzip: useGzip, statPaths: tarEntries.map((entry) => entry.path) },
          archive,
        ),
        timeoutSeconds: 60,
        signal: ctx.signal,
      });
      const batchStats = JSON.parse(rawStats || "{}") as Record<
        string,
        [number, string, string] | null
      >;
      state.initialized = true;
      for (const item of written) {
        const st = batchStats[item.manifestEntry.diskPath];
        if (st) {
          item.manifestEntry.size = st[0];
          item.manifestEntry.mtimeNs = st[1];
          item.manifestEntry.ino = st[2];
        }
      }
    }
    for (const item of landedFiles) {
      if (item.base) bases.set(item.documentId, item.base);
      state.entries.set(item.documentId, item.manifestEntry);
    }
  }

  if (!state.initialized || evictChats.length > 0) {
    await execNodeScript(lease, PULL_APPLY_SCRIPT, {
      cd: false,
      args: [lease.cwd],
      stdin: framePullApplyStdin({ gzip: false, statPaths: [], evictChats }),
      timeoutSeconds: 30,
      signal: ctx.signal,
    });
    state.initialized = true;
  }
  for (const evictedId of evictChats) chats.delete(evictedId);
}

interface Placed {
  /** The node's address when it is live; absent in Trash. */
  uri?: string;
  /** An address that reaches this node by id, in Trash or not. */
  pinned: string;
  /** A stored file's current MIME type. */
  mime?: string;
}

/**
 * Where the tree has each document now, read in one pass: a file the sandbox tracks is written by
 * id, so a writer's move is followed and a trashed node can be moved back before the write.
 * `idAt` answers which document a landed address names. Null when the tree couldn't be read.
 */
async function readPlaces(
  call: ToolCall,
  ids: readonly string[],
  uris: readonly string[] = [],
): Promise<{ byId: Map<string, Placed>; idAt: Map<string, string> } | null> {
  const empty = { byId: new Map<string, Placed>(), idAt: new Map<string, string>() };
  // Every sandbox path is relative to the Space root, so they share one tree.
  const area = areaOfPath("x")?.area;
  if (area === undefined || ids.length + uris.length === 0) return empty;
  const read = await call.context.port.readTree(area, {
    read: (scope) => {
      const projection = scope.writer.view(scope.view);
      const base = area === "." ? "" : area;
      const chain = (id: string) => {
        const nodes: TreeNode[] = [];
        for (
          let node = projection.nodes.get(id);
          node && node.id !== scope.root;
          node = node.parent === ROOT ? undefined : projection.nodes.get(node.parent)
        )
          nodes.unshift(node);
        return nodes;
      };
      const byId = new Map<string, Placed>();
      for (const id of ids) {
        const nodes = chain(id);
        if (nodes.length === 0 || nodes.some((node) => node.purged)) continue;
        const pinned = joinPath(base, ...nodes.map((node) => `${node.name}~${idHex(node.id)}`));
        const live = !nodes.some((node) => node.trashed);
        const mime = nodes.at(-1)?.blob?.mime;
        byId.set(id, {
          pinned,
          ...(live ? { uri: joinPath(base, ...nodes.map((node) => segmentOf(node))) } : {}),
          ...(mime ? { mime } : {}),
        });
      }
      const idAt = new Map<string, string>();
      if (uris.length > 0) {
        const wanted = new Set(uris);
        for (const node of projection.nodes.values()) {
          if (node.kind === "folder" || node.kind === "mount" || node.trashed) continue;
          const uri = joinPath(base, ...chain(node.id).map((each) => segmentOf(each)));
          if (wanted.has(uri)) idAt.set(uri, node.id);
        }
      }
      return { byId, idAt };
    },
  });
  return read.ok ? read.value : null;
}

interface PendingMove {
  from: string;
  to: string;
  documentId: string;
  entry: ManifestEntry;
  afterStat: StatEntry;
}

async function pushSandboxToSpace(
  deps: ToolWiringDeps,
  call: ToolCall,
  ctx: ToolHandlerContext,
  lease: ChatLease,
  chatId: ThreadId,
  projectId: string,
  bases: Map<string, Base>,
  signal?: AbortSignal,
): Promise<SandboxTaskSyncOutcome> {
  // Read the latest in-memory baseline inside the per-chat sync lock so concurrent bash calls
  // that landed while this command ran are preserved.
  const { state } = touchChatSyncState(lease.sandbox, chatId);
  const idAtDisk = new Map([...state.entries].map(([id, entry]) => [entry.diskPath, id]));
  const scan = await scanAfterExec(lease, [...idAtDisk.keys()], signal);

  const missingTracked: string[] = [];
  const modified: { path: string; stat: StatEntry; documentId: string }[] = [];

  for (const [documentId, entry] of state.entries) {
    const trackedState = scan.tracked.get(entry.diskPath);
    if (!trackedState || trackedState.status === "missing") {
      missingTracked.push(entry.diskPath);
    } else if (trackedState.status === "file") {
      if (
        trackedState.stat.size !== entry.size ||
        trackedState.stat.mtimeNs !== entry.mtimeNs ||
        trackedState.stat.ino !== entry.ino
      ) {
        modified.push({ path: entry.diskPath, stat: trackedState.stat, documentId });
      }
    }
    // status === "other" (e.g. symlink replacing a tracked file): leave tracked entry alone, do not delete.
  }

  // Detect moves by matching inode of a newly created regular file to a missing tracked file.
  const missingByIno = new Map<string, string[]>();
  for (const relPath of missingTracked) {
    const ino = state.entries.get(idAtDisk.get(relPath) as string)?.ino;
    if (!ino || ino === "0") continue;
    const list = missingByIno.get(ino) ?? [];
    list.push(relPath);
    missingByIno.set(ino, list);
  }

  const moves: PendingMove[] = [];
  const movedFromSet = new Set<string>();
  const created: { path: string; stat: StatEntry }[] = [];

  for (const item of scan.untracked) {
    const fromPath = missingByIno.get(item.stat.ino)?.shift();
    const documentId = fromPath && idAtDisk.get(fromPath);
    const entry = documentId && state.entries.get(documentId);
    if (fromPath && documentId && entry) {
      movedFromSet.add(fromPath);
      moves.push({ from: fromPath, to: item.path, documentId, entry, afterStat: item.stat });
      continue;
    }
    created.push(item);
  }

  const deleted = missingTracked.filter((relPath) => !movedFromSet.has(relPath)).sort();
  moves.sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));

  // Every file whose bytes may have changed: a move's are compared by hash like any edit's.
  const toRead: { path: string; stat: StatEntry; documentId?: string; move?: PendingMove }[] = [
    ...modified,
    ...created,
    ...moves.map((move) => ({
      path: move.to,
      stat: move.afterStat,
      documentId: move.documentId,
      move,
    })),
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  // Enforce batch cap before reading/syncing (without touching sync state).
  const totalChangedFiles = modified.length + created.length + moves.length + deleted.length;
  const totalChangedBytes = toRead.reduce((sum, item) => sum + item.stat.size, 0);
  if (totalChangedFiles > MAX_CHANGED_FILES || totalChangedBytes > MAX_BATCH_BYTES) {
    const folder = largestTopLevelFolder(
      toRead.map((item) => ({ path: item.path, size: item.stat.size })),
      deleted,
    );
    const folderLabel = folder === "." ? "workspace root" : `${folder}/`;
    const refusal = `Skipped syncing ${totalChangedFiles} changed files (${formatMiB(totalChangedBytes)}) — exceeds batch cap (${MAX_CHANGED_FILES} files / ${formatMiB(MAX_BATCH_BYTES)}). Largest top-level folder: ${folderLabel}. Add generated folders to .flowignore or remove them.`;
    return { files: [], stderrAppend: refusal };
  }

  const readByPath = await bulkReadSandboxFiles(
    lease,
    toRead.map((item) => item.path),
    MAX_BATCH_BYTES,
    signal,
  );
  const places = await readPlaces(call, [
    ...new Set([
      ...modified.map((item) => item.documentId),
      ...moves.map((move) => move.documentId),
      ...deleted.map((path) => idAtDisk.get(path) as string),
    ]),
  ]);
  // Without the tree, a tracked file would read as new and a deleted one as gone: sync nothing.
  if (!places)
    return {
      files: [],
      stderrAppend:
        "Skipped syncing: the Space couldn't be read. The sandbox's changes stay on disk and sync after the next command.",
    };

  // A plan names Space addresses; `diskOf` maps each back to the disk path it came from.
  const diskOf = new Map<string, string>();
  const steps: FlowPlan["steps"] = [];
  const textWrites: FlowPlan["writes"] = [];
  const written = new Map<string, { stat: StatEntry; hash: string; documentId?: string }>();
  /** Disk files whose bytes equal their baseline: only the stat moves forward. */
  const touched = new Map<string, StatEntry>();
  const preFailed: BashFileChange[] = [];
  const binaryWrites: ((index: number) => Promise<BashFileChange>)[] = [];
  const succeededBinaries = new Map<
    string,
    { documentId: string; address: string; storageUrl: string; stat: StatEntry; hash: string }
  >();

  /** A restore's pinned source path, shown to the model as the address the file had. */
  const trashedFrom = new Map<string, string>();

  const binaryWrite = (
    relPath: string,
    bytes: Uint8Array,
    kind: { mimeType: string; fileType: DocumentFileType },
    stat: StatEntry,
    change: BashFileChange["change"],
    known?: { documentId: string; address: string },
  ) =>
    binaryWrites.push(async (index): Promise<BashFileChange> => {
      const failed = (message: string): BashFileChange => ({
        change,
        path: relPath,
        failed: message,
      });
      const address = known?.address ?? relPath;
      const target = await threadContainerTarget(call.context.resolution, address);
      if (!target) return failed("file destination not found");
      const grant = await deps.fileAccess.authorize(call.principal, target, "edit");
      if (isFileAccessDenied(grant)) return failed(grant.reason);
      const { mimeType, fileType } = kind;
      const key = `sandbox/${projectId}/${randomUUID()}`;
      const put = await deps.objectStore.put(key, bytes, mimeType);
      if (!put.ok) return failed(put.error.message);
      const storageUrl = createObjectStorageUrl(key);
      const basename = address.slice(address.lastIndexOf("/") + 1);
      let edit: string | undefined;
      const admitted = await runWithEditGrants(deps.fileAccess, [grant], () =>
        call.context.port.writeBinary(address, {
          fileType,
          storageUrl,
          mimeType,
          sizeBytes: bytes.byteLength,
          filename: splitExtension(basename),
          ...(known ? { documentId: known.documentId } : { arrival: "program" as const }),
          origin: {
            type: "agent",
            agentSlug: ctx.agentSlug,
            threadId: ctx.threadId,
            turnId: ctx.turnId,
          },
          recordWrite: async ({ op, documentId, record, folders, draftId, uri }) => {
            const receipt = await deps.documentSync.treeHistory().recordAgentTreeChange({
              subject: documentId,
              nodes: [{ nodeId: documentId, beforeAt: op === "create" ? null : uri, afterAt: uri }],
              records: [...folders, { record, node: documentId }],
              op,
              threadId: ctx.threadId as ThreadId,
              ...(ctx.turnId ? { turnId: ctx.turnId as TurnId } : {}),
              ...(ctx.responseIdentity ? { responseIdentity: ctx.responseIdentity } : {}),
              ...(ctx.toolCallId ? { toolCallId: `${ctx.toolCallId}:${index}` } : {}),
              ...(draftId ? { draftId } : {}),
              shownAt: uri,
            });
            edit = receipt.handle;
          },
        }),
      );
      if (!admitted.ok) return failed(admitted.refusal.refused[0]?.reason ?? "not saved");
      const result = admitted.value;
      if (!result.ok)
        return failed(("message" in result.error && result.error.message) || result.error.code);
      succeededBinaries.set(relPath, {
        documentId: result.value.documentId,
        address: result.value.uri || address,
        storageUrl,
        stat,
        hash: sha256(bytes),
      });
      return {
        change,
        path: result.value.uri || address,
        ...(edit ? { edit } : {}),
        destination: result.value.placement,
      };
    });

  for (const { path: relPath, stat, documentId, move } of toRead) {
    const place = documentId ? places.byId.get(documentId) : undefined;
    // A node purged from the Space is gone: what the sandbox holds arrives as a new file.
    const existing = documentId && place ? state.entries.get(documentId) : undefined;
    const change = existing ? "edited" : "created";
    const read = readByPath.get(relPath) ?? { ok: false as const, reason: "missing" as const };
    if (!read.ok) {
      preFailed.push({
        change,
        path: relPath,
        failed:
          read.reason === "too_large" ? "file exceeds 100 MB limit" : "file vanished before sync",
      });
      continue;
    }
    const bytes = read.bytes;
    const hash = sha256(bytes);

    if (existing && documentId && place) {
      // A file Flow already tracks keeps its stored kind and is written by id, wherever the node
      // is now. Moving it (to its new disk name, or back where it was) restores it from Trash.
      const mismatch = existing.kind === "text" && textEncodingOf(bytes) !== "utf-8";
      const to = move ? relPath : place.uri === undefined ? existing.address : undefined;
      if (to !== undefined && !mismatch) {
        steps.push({ op: "mv", from: place.uri ?? place.pinned, to });
        if (place.uri === undefined) trashedFrom.set(place.pinned, existing.address);
        diskOf.set(to, relPath);
      }
      if (hash === existing.hash) {
        touched.set(relPath, stat);
        continue;
      }
      if (existing.kind === "binary") {
        // A stored file keeps its type when the new bytes carry no signature (SVG, plain text).
        const mimeType = normalizeMime(
          (await sniffMime(bytes)) ??
            place.mime ??
            storedExtensionMime(splitExtension(existing.address).extension) ??
            "application/octet-stream",
        );
        binaryWrite(
          relPath,
          bytes,
          { mimeType, fileType: documentFileTypeFor({ filetype: null, mimeType }) ?? "binary" },
          stat,
          change,
          { documentId, address: to ?? place.uri ?? existing.address },
        );
        continue;
      }
      if (!mismatch) {
        const path = to ?? (place.uri as string);
        const base = baseOf(existing);
        if (base) bases.set(documentId, base);
        diskOf.set(path, relPath);
        textWrites.push({ path, text: utf8.decode(bytes), documentId });
        written.set(relPath, { stat, hash, documentId });
        continue;
      }
      // Binary bytes replace a text or prose document: it goes to Trash, and the bytes arrive as
      // a new file at its name.
      if (place.uri !== undefined) {
        steps.push({ op: "rm", path: place.uri });
        diskOf.set(place.uri, relPath);
      }
    }

    const sniffed = await sniffMime(bytes);
    const kind = fileKindOf({
      address: sourceAddress("space", relPath),
      arrival: "program",
      bytes,
      ...(sniffed ? { mimeType: sniffed } : {}),
    });
    if (!kind.ok) {
      preFailed.push({ change: "created", path: relPath, failed: kind.error.message });
      continue;
    }
    if (kind.value.kind === "stored") {
      binaryWrite(relPath, bytes, kind.value, stat, "created");
      continue;
    }
    diskOf.set(relPath, relPath);
    textWrites.push({ path: relPath, text: utf8.decode(bytes), documentId: null });
    written.set(relPath, { stat, hash });
  }

  const deletedFiles = new Set(deleted);
  const packageDeletes = new Map<string, string[]>(
    scan.missingPackages.flatMap((pkg) => {
      const files = [...idAtDisk.keys()].filter((file) => file.startsWith(`${pkg}/`));
      return files.length && files.every((file) => deletedFiles.has(file))
        ? [[`${pkg}/`, files] as const]
        : [];
    }),
  );
  for (const files of packageDeletes.values()) for (const file of files) deletedFiles.delete(file);

  const deleteAddresses: string[] = [];
  /** Files deleted on disk whose node is already gone from the Space: nothing to send. */
  const alreadyGone: string[] = [];
  for (const file of deletedFiles) {
    const uri = places.byId.get(idAtDisk.get(file) as string)?.uri;
    if (uri === undefined) {
      alreadyGone.push(file);
      continue;
    }
    diskOf.set(uri, file);
    deleteAddresses.push(uri);
  }
  const plan: FlowPlan = {
    steps,
    writes: textWrites,
    deletes: [...packageDeletes.keys(), ...deleteAddresses],
  };

  const write = createWriteHandler(
    {
      ...deps,
      shownLinks: {
        forDocument: async (threadId, documentId) => [
          ...(await deps.shownLinks.forDocument(threadId, documentId)),
          ...shownInCall(bases.get(documentId)?.showing),
        ],
      },
    },
    "program",
  );

  const syncCtx: ToolHandlerContext = {
    ...ctx,
    signal: signal ?? new AbortController().signal,
  };
  const landed = await flush(write, call, syncCtx, plan, bases, { preFailed, binaryWrites });

  // The baseline moves forward ONLY for changes that landed.
  const moveByTo = new Map(moves.map((move) => [move.to, move]));
  for (const file of alreadyGone) state.entries.delete(idAtDisk.get(file) as string);
  for (const [diskPath, stat] of touched) {
    const entry = state.entries.get(
      idAtDisk.get(diskPath) ?? moveByTo.get(diskPath)?.documentId ?? "",
    );
    if (entry) Object.assign(entry, stat);
  }
  const createdEntries = new Map<string, ManifestEntry>();
  for (const item of landed) {
    if (item.change.failed) continue;
    const planPath = item.sourcePath ?? item.change.path;
    const diskPath = diskOf.get(planPath) ?? planPath;
    const landedAt = item.change.path.replace(/^\//, "");
    if (item.change.change === "moved") {
      const entry = state.entries.get(
        idAtDisk.get(diskPath) ?? moveByTo.get(diskPath)?.documentId ?? "",
      );
      if (entry) Object.assign(entry, { diskPath, address: landedAt });
    } else if (item.change.change === "copied") {
      // Flow copied: the shell still removed the source. Dropping its entry lets the next pull restore it.
      const move = moveByTo.get(diskPath);
      if (move) state.entries.delete(move.documentId);
    } else if (item.change.change === "deleted") {
      for (const file of packageDeletes.get(planPath) ?? [diskPath]) {
        const id = idAtDisk.get(file);
        if (id && state.entries.get(id)?.diskPath === file) state.entries.delete(id);
      }
    } else if (item.change.change === "edited" || item.change.change === "created") {
      const meta = written.get(diskPath);
      if (!meta) continue;
      const prev = meta.documentId ? state.entries.get(meta.documentId) : undefined;
      const frontier = item.evidence?.frontier ?? prev?.baseFrontier;
      const entry: ManifestEntry = {
        diskPath,
        address: landedAt,
        kind: "text",
        ...(frontier ? { baseFrontier: frontier } : {}),
        ...(prev?.showing ? { showing: prev.showing } : {}),
        hash: meta.hash,
        ...meta.stat,
      };
      if (meta.documentId) state.entries.set(meta.documentId, entry);
      else createdEntries.set(landedAt, entry);
    }
  }

  if (createdEntries.size > 0) {
    // Unread, a created file stays out of the baseline until the next pull adopts it.
    const placed = await readPlaces(call, [], [...createdEntries.keys()]);
    for (const [uri, entry] of createdEntries) {
      const id = placed?.idAt.get(uri);
      if (id) state.entries.set(id, entry);
    }
  }

  for (const [diskPath, bin] of succeededBinaries) {
    state.entries.set(bin.documentId, {
      diskPath,
      address: bin.address,
      kind: "binary",
      storageUrl: bin.storageUrl,
      hash: bin.hash,
      ...bin.stat,
    });
  }

  const evidence = mergedEvidence(landed, bases);
  return {
    files: landed.map(({ change }) => {
      const from = "from" in change && change.from ? trashedFrom.get(change.from) : undefined;
      return from ? { ...change, from } : change;
    }),
    ...(evidence ? { evidence } : {}),
  };
}

export interface RunSandboxBashInput {
  command: string;
  timeoutMs?: number;
  background?: boolean;
  monitor?: boolean;
}

export async function runSandboxBash(
  deps: ToolWiringDeps,
  call: ToolCall,
  ctx: ToolHandlerContext,
  input: RunSandboxBashInput,
) {
  const sandboxHost = deps.sandboxHost;
  const taskManager = deps.sandboxTaskManager;
  if (!sandboxHost || !taskManager) {
    throw new Error("runSandboxBash requires sandboxHost and sandboxTaskManager");
  }

  const thread = call.context.resolution.thread;
  const writerId = thread.userId as UserId;
  const chatId = thread.id as ThreadId;
  const projectId = thread.projectId;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let lease: ChatLease | null = null;
    let leaseOwnedByTaskManager = false;
    let commandRan = false;
    try {
      lease = await sandboxHost.openChat(writerId, chatId, ctx.signal);
      const activeLease = lease;
      const bases = new Map<string, Base>();

      // 1. Sync-In: serialized per chat so concurrent bash calls share one baseline.
      const pulled = await taskManager.withChatSyncLock(chatId, () =>
        pullSpaceIntoSandbox(deps, call, ctx, activeLease, chatId, bases),
      );
      if (pulled) {
        await activeLease.release();
        return toolError({ message: pulled.unread });
      }

      // 2. Run via SandboxTaskManager (takes ownership of releasing lease).
      leaseOwnedByTaskManager = true;
      const started = await taskManager.start({
        writerId,
        projectId: projectId as ProjectId,
        threadId: chatId,
        turnId: ctx.turnId as TurnId,
        toolCallId: ctx.toolCallId ?? randomUUID(),
        command: input.command,
        execCommand: `cd ${shellQuote(activeLease.cwd)} && ${input.command}`,
        lease: activeLease,
        syncOut: (signal) => {
          commandRan = true;
          return pushSandboxToSpace(deps, call, ctx, activeLease, chatId, projectId, bases, signal);
        },
        ...(input.background !== undefined ? { background: input.background } : {}),
        ...(input.monitor !== undefined ? { monitor: input.monitor } : {}),
        ...(input.timeoutMs !== undefined ? { syncWaitMs: input.timeoutMs } : {}),
        signal: ctx.signal,
      });

      if (!started.ok) {
        return toolError({ message: started.message });
      }
      if (started.detached) {
        return { output: started.output };
      }
      return {
        output: started.output,
        ...(started.evidence ? { evidence: started.evidence } : {}),
      };
    } catch (error) {
      if (error instanceof SandboxEndedError && lease) {
        await lease.invalidate();
      }
      const canRetry =
        attempt === 0 && !commandRan && error instanceof SandboxEndedError && !ctx.signal.aborted;
      if (canRetry) {
        if (lease && !leaseOwnedByTaskManager) await lease.release();
        continue;
      }
      if (lease && !leaseOwnedByTaskManager) await lease.release();
      throw error;
    }
  }

  throw new Error("Unreachable: sandbox bash retry loop exhausted");
}

interface BashTaskInput {
  taskId: string;
  action: "status" | "wait" | "stop" | "unmonitor" | "monitor";
  waitMs?: number;
}

export function createBashTaskHandler(deps: ToolWiringDeps) {
  return async (input: unknown, ctx: ToolHandlerContext) => {
    const args = input as BashTaskInput;
    const call = await resolveToolCall(deps, "bash_task", ctx);
    if (isToolError(call)) return call;

    const thread = call.context.resolution.thread;
    const writerId = thread.userId as UserId;
    const threadId = thread.id as ThreadId;

    if (!deps.sandboxTaskManager || !deps.isSubscribed || !(await deps.isSubscribed(writerId))) {
      return toolError({ message: "Background bash tasks require an active sandbox." });
    }

    const auth = { writerId, threadId };
    let snapshot = null;
    switch (args.action) {
      case "status":
        snapshot = deps.sandboxTaskManager.status(args.taskId, auth);
        break;
      case "wait":
        snapshot = await deps.sandboxTaskManager.wait(args.taskId, auth, args.waitMs, ctx.signal);
        break;
      case "stop":
        snapshot = await deps.sandboxTaskManager.stop(args.taskId, auth);
        break;
      case "unmonitor":
        snapshot = await deps.sandboxTaskManager.setMonitor(args.taskId, auth, false);
        break;
      case "monitor":
        snapshot = await deps.sandboxTaskManager.setMonitor(args.taskId, auth, true);
        break;
    }

    if (!snapshot) {
      return toolError({
        message: `No background bash task "${args.taskId}" found in this chat.`,
      });
    }
    return { output: snapshot };
  };
}
