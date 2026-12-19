import { randomUUID } from "node:crypto";
import type { LinkShowing, ObservationFrontier } from "@meridian/agent-edit/integration";
import type { DocumentId, ThreadId, TurnId, UserId } from "@meridian/contracts";
import { isReservedCommentPath } from "@meridian/contracts/address";
import { AGENTS_ROOT, LEGACY_AGENTS_ROOT } from "@meridian/contracts/agents";
import { documentFileTypeFor, splitExtension } from "@meridian/contracts/protocol";
import type { BashFileChange } from "@meridian/contracts/threads";
import { type Sandbox, SandboxEndedError } from "@meridian-flow/runtime/sandbox";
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
import {
  type Base,
  flush,
  landedBashInstructionTargets,
  mergedEvidence,
  shownInCall,
} from "./bash-flush.js";
import { createWriteHandler, resolveDocumentAddress } from "./document-tools.js";
import { documentGrant } from "./file-access.js";
import type { FlowPlan } from "./mini-bash-fs.js";
import { readDocument } from "./read-document.js";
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
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_CHAT_WORKSPACES = 10;
const NUL_SNIFF_BYTES = 8 * 1024;
const PULL_READ_CONCURRENCY = 16;
const PULL_BATCH_BYTES = 32 * 1024 * 1024;
const PULL_UNKNOWN_SIZE_BYTES = 64 * 1024;

const encoder = new TextEncoder();
const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

const BINARY_EXTENSIONS = new Set([
  ".epub",
  ".docx",
  ".pdf",
  ".mp3",
  ".m4b",
  ".wav",
  ".m4a",
  ".ogg",
  ".flac",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".zip",
  ".gz",
  ".tar",
  ".wasm",
  ".woff2",
  ".ttf",
  ".otf",
]);

const EXTENSION_MIME: Record<string, string> = {
  ".epub": "application/epub+zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".m4b": "audio/mp4",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

interface ManifestEntry {
  documentId: string;
  kind: "text" | "binary";
  baseFrontier?: ObservationFrontier;
  showing?: LinkShowing;
  updatedAt?: string;
  storageUrl?: string;
  size: number;
  mtimeNs: string;
  ino: string;
}

interface ChatSyncState {
  /** True once `/workspaces/<chatId>/space` has been ensured on this sandbox. */
  initialized: boolean;
  entries: Record<string, ManifestEntry>;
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
  const created: ChatSyncState = { initialized: false, entries: {} };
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
 * framed stdin (`[uint32be metaLen][JSON meta][archive]`), `lstat`s the newly unpacked paths,
 * unlinks files deleted externally in Space ONLY when their disk stat still matches the baseline
 * (preserving unsynced local edits), and prunes evicted inactive chat directories.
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

for (const item of meta.removed || []) {
  const full = path.join(root, item.path);
  try {
    const st = fs.lstatSync(full, { bigint: true });
    if (
      st.isFile() &&
      Number(st.size) === item.size &&
      st.mtimeNs.toString() === item.mtimeNs &&
      st.ino.toString() === item.ino
    ) {
      fs.unlinkSync(full);
    }
  } catch {}
}

const workspacesDir = path.join(root, "..", "..");
for (const chatId of meta.evictChats || []) {
  if (!chatId || chatId.includes("/") || chatId === "." || chatId === "..") continue;
  try { fs.rmSync(path.join(workspacesDir, chatId), { recursive: true, force: true }); } catch {}
}

process.stdout.write(JSON.stringify(out));
`.trim();

/**
 * `lstat`s relative paths (JSON array on stdin) inside `space/` before overwriting tracked files
 * whose Space metadata changed, so unsynced local edits are never clobbered.
 */
const STAT_CHECK_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const root = process.cwd();
const relPaths = JSON.parse(fs.readFileSync(0, "utf8") || "[]");
const out = {};
for (const rel of relPaths) {
  try {
    const st = fs.lstatSync(path.join(root, rel), { bigint: true });
    out[rel] = st.isFile() ? [Number(st.size), st.mtimeNs.toString(), st.ino.toString()] : null;
  } catch {
    out[rel] = null;
  }
}
process.stdout.write(JSON.stringify(out));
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

async function statSandboxPaths(
  lease: ChatLease,
  relPaths: readonly string[],
  signal?: AbortSignal,
): Promise<Record<string, [number, string, string] | null>> {
  if (relPaths.length === 0) return {};
  const raw = await execNodeScript(lease, STAT_CHECK_SCRIPT, {
    stdin: JSON.stringify(relPaths),
    signal,
  });
  return JSON.parse(raw || "{}") as Record<string, [number, string, string] | null>;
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

type ClassifiedFile =
  | { kind: "binary" }
  | { kind: "text"; text: string }
  | { kind: "text_too_large"; sizeBytes: number };

function classifyFile(path: string, bytes: Uint8Array): ClassifiedFile {
  const dot = path.lastIndexOf(".");
  if (dot !== -1 && BINARY_EXTENSIONS.has(path.slice(dot).toLowerCase())) {
    return { kind: "binary" };
  }
  const sniffLen = Math.min(bytes.byteLength, NUL_SNIFF_BYTES);
  for (let i = 0; i < sniffLen; i += 1) {
    if (bytes[i] === 0) return { kind: "binary" };
  }
  try {
    const text = strictUtf8Decoder.decode(bytes);
    if (bytes.byteLength > MAX_TEXT_BYTES) {
      return { kind: "text_too_large", sizeBytes: bytes.byteLength };
    }
    return { kind: "text", text };
  } catch {
    return { kind: "binary" };
  }
}

async function detectBinaryMime(path: string, bytes: Uint8Array): Promise<string> {
  const sniffed = await sniffMime(bytes);
  if (sniffed) return normalizeMime(sniffed);
  const dot = path.lastIndexOf(".");
  if (dot !== -1) {
    const ext = path.slice(dot).toLowerCase();
    const mapped = EXTENSION_MIME[ext];
    if (mapped) return normalizeMime(mapped);
  }
  return "application/octet-stream";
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
): Promise<void> {
  const { port } = call.context;
  const { principal } = call;
  const { state, chats } = touchChatSyncState(lease.sandbox, chatId);
  const seenPaths = new Set<string>();

  interface PullCandidate {
    relPath: string;
    documentId: DocumentId;
    editable: boolean;
    updatedAt?: string;
    sizeBytes?: number;
    prev?: ManifestEntry;
  }
  const candidates: PullCandidate[] = [];

  async function walkSpace(address: string): Promise<void> {
    const listed = await port.list(address === "" ? "/" : address);
    if (!listed.ok) return;

    const entries = listed.value.entries.filter((entry) => !isReservedCommentPath(entry.uri));
    const fileIds = entries.flatMap((entry) =>
      entry.kind === "file" && entry.documentId ? [entry.documentId as DocumentId] : [],
    );
    const access =
      fileIds.length > 0
        ? await deps.fileAccess.listAccess(principal, fileIds)
        : new Map<DocumentId, { level: string }>();

    for (const entry of entries) {
      const uri = entry.uri.replace(/\/$/, "");
      const name = uri.slice(uri.lastIndexOf("/") + 1);
      if (!name) continue;
      const relPath =
        address === "" || address.endsWith("/") ? `${address}${name}` : `${address}/${name}`;

      if (entry.kind === "directory") {
        await walkSpace(relPath);
        continue;
      }

      if (!entry.documentId || !access.get(entry.documentId as DocumentId)?.level) continue;
      seenPaths.add(relPath);

      const prev = state.entries[relPath];
      if (entry.editable) {
        const unchanged =
          prev &&
          prev.kind === "text" &&
          prev.documentId === entry.documentId &&
          entry.updatedAt !== undefined &&
          prev.updatedAt === entry.updatedAt;
        if (unchanged) continue;
      } else {
        const unchanged =
          prev &&
          prev.kind === "binary" &&
          prev.documentId === entry.documentId &&
          entry.updatedAt !== undefined &&
          prev.updatedAt === entry.updatedAt &&
          (entry.sizeBytes === undefined || prev.size === entry.sizeBytes);
        if (unchanged) continue;
      }

      candidates.push({
        relPath,
        documentId: entry.documentId as DocumentId,
        editable: Boolean(entry.editable),
        ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
        ...(entry.sizeBytes !== undefined ? { sizeBytes: entry.sizeBytes } : {}),
        ...(prev ? { prev } : {}),
      });
    }
  }

  await walkSpace("");

  const removedFromSpace: { path: string; size: number; mtimeNs: string; ino: string }[] = [];
  for (const [relPath, entry] of Object.entries(state.entries)) {
    if (!seenPaths.has(relPath)) {
      removedFromSpace.push({
        path: relPath,
        size: entry.size,
        mtimeNs: entry.mtimeNs,
        ino: entry.ino,
      });
    }
  }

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

  // Check disk stats for tracked files whose Space metadata changed so we never clobber unsynced local edits.
  const trackedToCheck = candidates.filter((c) => c.prev !== undefined).map((c) => c.relPath);
  const diskStats = await statSandboxPaths(lease, trackedToCheck, ctx.signal);

  const toPull: PullCandidate[] = [];
  for (const candidate of candidates) {
    const { relPath, prev } = candidate;
    if (prev) {
      const disk = diskStats[relPath];
      const matchesManifest =
        disk !== null &&
        disk !== undefined &&
        disk[0] === prev.size &&
        disk[1] === prev.mtimeNs &&
        disk[2] === prev.ino;
      if (!matchesManifest) {
        // Keep the unsynced local change and its original baseFrontier so the next flush merges via Loro.
        if (prev.baseFrontier || prev.showing) {
          bases.set(prev.documentId, {
            ...(prev.baseFrontier ? { frontier: prev.baseFrontier } : {}),
            ...(prev.showing ? { showing: prev.showing } : {}),
          });
        }
        continue;
      }
    }
    toPull.push(candidate);
  }

  interface FetchedFile {
    relPath: string;
    bytes: Uint8Array;
    base?: { documentId: DocumentId; base: Base };
    manifestEntry: ManifestEntry;
  }

  async function fetchCandidate(candidate: PullCandidate): Promise<FetchedFile | null> {
    const { relPath } = candidate;
    if (candidate.editable) {
      const resolved = await resolveDocumentAddress(call.context, "read", relPath);
      if (isToolError(resolved)) return null;
      const grant = await documentGrant(deps, principal, "read", resolved, "read");
      if (isToolError(grant)) return null;
      const outcome = await readDocument(deps, grant, resolved, { hostRead: "text" }, ctx);
      if (outcome.isError || outcome.text === undefined) return null;

      const bytes = encoder.encode(outcome.text);
      const base: Base = {
        ...(outcome.frontier ? { frontier: outcome.frontier } : {}),
        ...(outcome.showing ? { showing: outcome.showing } : {}),
      };
      return {
        relPath,
        bytes,
        ...(base.frontier || base.showing
          ? { base: { documentId: resolved.documentId, base } }
          : {}),
        manifestEntry: {
          documentId: resolved.documentId,
          kind: "text",
          ...(outcome.frontier ? { baseFrontier: outcome.frontier } : {}),
          ...(outcome.showing ? { showing: outcome.showing } : {}),
          ...(candidate.updatedAt !== undefined ? { updatedAt: candidate.updatedAt } : {}),
          size: bytes.byteLength,
          mtimeNs: "0",
          ino: "0",
        },
      };
    }

    const ref = await port.stat(relPath);
    if (!ref.ok || ref.value.kind !== "binary") return null;
    const storageUrl = ref.value.storageUrl;
    const key = objectStoreKeyFromStorageUrl(storageUrl);
    if (!key) return null;
    const stored = await deps.objectStore.get(key);
    if (!stored.ok) return null;
    return {
      relPath,
      bytes: stored.value.bytes,
      manifestEntry: {
        documentId: candidate.documentId,
        kind: "binary",
        storageUrl,
        ...(candidate.updatedAt !== undefined ? { updatedAt: candidate.updatedAt } : {}),
        size: stored.value.bytes.byteLength,
        mtimeNs: "0",
        ino: "0",
      },
    };
  }

  let appliedRemovalsAndEvictions = false;

  const applyRemovedAndEvictedState = () => {
    for (const item of removedFromSpace) delete state.entries[item.path];
    for (const evictedId of evictChats) chats.delete(evictedId);
    appliedRemovalsAndEvictions = true;
  };

  // Batches bound server memory: a Space's binaries can far exceed what one archive should hold.
  const batches = [...batchBySize(toPull)];
  for (let batchIdx = 0; batchIdx < batches.length; batchIdx += 1) {
    const batch = batches[batchIdx];
    if (!batch) continue;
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
    if (landedFiles.length === 0) continue;

    // Skip gzip on binary-only batches (MP3/PNG/PDF/EPUB are already compressed).
    const useGzip = landedFiles.some((item) => item.manifestEntry.kind === "text");
    const tarEntries = landedFiles.map(
      (item): TarEntry => ({ path: item.relPath, bytes: item.bytes }),
    );
    const archive = useGzip ? await packTarGz(tarEntries) : packTar(tarEntries);
    const isLastBatch = batchIdx === batches.length - 1;
    const statPaths = landedFiles.map((item) => item.relPath);
    const rawStats = await execNodeScript(lease, PULL_APPLY_SCRIPT, {
      cd: false,
      args: [lease.cwd],
      stdin: framePullApplyStdin(
        {
          gzip: useGzip,
          statPaths,
          removed: isLastBatch ? removedFromSpace : [],
          evictChats: isLastBatch ? evictChats : [],
        },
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
    for (const item of landedFiles) {
      if (item.base) {
        bases.set(item.base.documentId, item.base.base);
      }
      const st = batchStats[item.relPath];
      if (st) {
        item.manifestEntry.size = st[0];
        item.manifestEntry.mtimeNs = st[1];
        item.manifestEntry.ino = st[2];
      }
      state.entries[item.relPath] = item.manifestEntry;
    }
    if (isLastBatch) applyRemovedAndEvictedState();
  }

  if (
    !appliedRemovalsAndEvictions &&
    (!state.initialized || removedFromSpace.length > 0 || evictChats.length > 0)
  ) {
    await execNodeScript(lease, PULL_APPLY_SCRIPT, {
      cd: false,
      args: [lease.cwd],
      stdin: framePullApplyStdin({
        gzip: false,
        statPaths: [],
        removed: removedFromSpace,
        evictChats,
      }),
      timeoutSeconds: 30,
      signal: ctx.signal,
    });
    state.initialized = true;
    applyRemovedAndEvictedState();
  }
}

interface PendingMove {
  from: string;
  to: string;
  entry: ManifestEntry;
  afterStat: StatEntry;
  contentChanged: boolean;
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
  const trackedKeys = Object.keys(state.entries);
  const scan = await scanAfterExec(lease, trackedKeys, signal);

  const missingTracked: string[] = [];
  const modified: { path: string; stat: StatEntry; entry: ManifestEntry }[] = [];

  for (const [relPath, entry] of Object.entries(state.entries)) {
    const trackedState = scan.tracked.get(relPath);
    if (!trackedState || trackedState.status === "missing") {
      missingTracked.push(relPath);
    } else if (trackedState.status === "file") {
      if (
        trackedState.stat.size !== entry.size ||
        trackedState.stat.mtimeNs !== entry.mtimeNs ||
        trackedState.stat.ino !== entry.ino
      ) {
        modified.push({ path: relPath, stat: trackedState.stat, entry });
      }
    }
    // status === "other" (e.g. symlink replacing a tracked file): leave tracked entry alone, do not delete.
  }

  // Detect moves by matching inode of a newly created regular file to a missing tracked file.
  const missingByIno = new Map<string, string[]>();
  for (const relPath of missingTracked) {
    const ino = state.entries[relPath]?.ino;
    if (!ino || ino === "0") continue;
    const list = missingByIno.get(ino) ?? [];
    list.push(relPath);
    missingByIno.set(ino, list);
  }

  const moves: PendingMove[] = [];
  const movedFromSet = new Set<string>();
  const created: { path: string; stat: StatEntry }[] = [];

  for (const item of scan.untracked) {
    const candidates = missingByIno.get(item.stat.ino);
    const fromPath = candidates?.shift();
    if (fromPath) {
      const entry = state.entries[fromPath];
      if (entry) {
        movedFromSet.add(fromPath);
        const contentChanged = item.stat.size !== entry.size || item.stat.mtimeNs !== entry.mtimeNs;
        moves.push({
          from: fromPath,
          to: item.path,
          entry,
          afterStat: item.stat,
          contentChanged,
        });
        continue;
      }
    }
    created.push(item);
  }

  const deleted = missingTracked.filter((relPath) => !movedFromSet.has(relPath)).sort();
  moves.sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));

  // Files whose content needs to be read and uploaded/written.
  const toWrite: {
    path: string;
    stat: StatEntry;
    existing?: ManifestEntry;
  }[] = [
    ...modified.map((item) => ({ path: item.path, stat: item.stat, existing: item.entry })),
    ...created.map((item) => ({ path: item.path, stat: item.stat })),
    ...moves
      .filter((move) => move.contentChanged)
      .map((move) => ({ path: move.to, stat: move.afterStat, existing: move.entry })),
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  // Enforce batch cap before reading/syncing (without touching sync state).
  const totalChangedFiles = modified.length + created.length + moves.length + deleted.length;
  const totalChangedBytes = toWrite.reduce((sum, item) => sum + item.stat.size, 0);
  if (totalChangedFiles > MAX_CHANGED_FILES || totalChangedBytes > MAX_BATCH_BYTES) {
    const folder = largestTopLevelFolder(
      [
        ...toWrite.map((item) => ({ path: item.path, size: item.stat.size })),
        ...moves.filter((move) => !move.contentChanged).map((move) => ({ path: move.to, size: 0 })),
      ],
      deleted,
    );
    const folderLabel = folder === "." ? "workspace root" : `${folder}/`;
    const refusal = `Skipped syncing ${totalChangedFiles} changed files (${formatMiB(totalChangedBytes)}) — exceeds batch cap (${MAX_CHANGED_FILES} files / ${formatMiB(MAX_BATCH_BYTES)}). Largest top-level folder: ${folderLabel}. Add generated folders to .flowignore or remove them.`;
    return { files: [], stderrAppend: refusal };
  }

  // Classify changed files and build one unified flush (moves -> text writes -> binary writes -> deletes).
  const textWrites: FlowPlan["writes"] = [];
  const textWriteMeta = new Map<string, { stat: StatEntry; existing?: ManifestEntry }>();
  const preFailed: BashFileChange[] = [];
  const binaryWrites: (() => Promise<BashFileChange>)[] = [];
  const succeededBinaries = new Map<
    string,
    { documentId: string; storageUrl: string; stat: StatEntry }
  >();

  const readByPath = await bulkReadSandboxFiles(
    lease,
    toWrite.map((item) => item.path),
    MAX_BATCH_BYTES,
    signal,
  );

  for (const { path: relPath, stat, existing } of toWrite) {
    const read = readByPath.get(relPath) ?? { ok: false as const, reason: "missing" as const };
    if (!read.ok) {
      preFailed.push({
        change: existing ? "edited" : "created",
        path: relPath,
        failed:
          read.reason === "too_large" ? "file exceeds 100 MB limit" : "file vanished before sync",
      });
      continue;
    }

    const classified = classifyFile(relPath, read.bytes);
    if (classified.kind === "text_too_large") {
      preFailed.push({
        change: existing ? "edited" : "created",
        path: relPath,
        failed: `text file exceeds ${formatMiB(MAX_TEXT_BYTES)} limit (${formatMiB(classified.sizeBytes)}); split it into smaller documents or add it to .flowignore`,
      });
      continue;
    }

    if (classified.kind === "binary") {
      const bytes = read.bytes;
      binaryWrites.push(async (): Promise<BashFileChange> => {
        const change = existing ? "edited" : "created";
        const failed = (message: string): BashFileChange => ({
          change,
          path: relPath,
          failed: message,
        });
        const target = await threadContainerTarget(call.context.resolution, relPath);
        if (!target) return failed("file destination not found");
        const grant = await deps.fileAccess.authorize(call.principal, target, "edit");
        if (isFileAccessDenied(grant)) return failed(grant.reason);
        const mimeType = await detectBinaryMime(relPath, bytes);
        const fileType = documentFileTypeFor({ filetype: null, mimeType }) ?? "binary";
        const key = `sandbox/${projectId}/${randomUUID()}`;
        const put = await deps.objectStore.put(key, bytes, mimeType);
        if (!put.ok) return failed(put.error.message);
        const storageUrl = createObjectStorageUrl(key);
        const basename = relPath.slice(relPath.lastIndexOf("/") + 1);
        const admitted = await runWithEditGrants(deps.fileAccess, [grant], () =>
          call.context.port.writeBinary(relPath, {
            fileType,
            storageUrl,
            mimeType,
            sizeBytes: bytes.byteLength,
            filename: splitExtension(basename),
            origin: {
              type: "agent",
              agentSlug: ctx.agentSlug,
              threadId: ctx.threadId,
              turnId: ctx.turnId,
            },
          }),
        );
        if (!admitted.ok) return failed(admitted.refusal.refused[0]?.reason ?? "not saved");
        const written = admitted.value;
        if (!written.ok)
          return failed(
            ("message" in written.error && written.error.message) || written.error.code,
          );
        succeededBinaries.set(relPath, {
          documentId: written.value.documentId,
          storageUrl,
          stat,
        });
        return {
          change,
          path: written.value.uri || relPath,
          destination: written.value.placement,
        };
      });
    } else {
      if (existing?.kind === "text" && (existing.baseFrontier || existing.showing)) {
        bases.set(existing.documentId, {
          ...(existing.baseFrontier ? { frontier: existing.baseFrontier } : {}),
          ...(existing.showing ? { showing: existing.showing } : {}),
        });
      }
      textWrites.push({
        path: relPath,
        text: classified.text,
        documentId: existing?.kind === "text" ? existing.documentId : null,
      });
      textWriteMeta.set(relPath, { stat, existing });
    }
  }

  const deletedFiles = new Set(deleted);
  const packageDeletes = new Map<string, string[]>(
    scan.missingPackages.flatMap((pkg) => {
      const files = Object.keys(state.entries).filter((file) => file.startsWith(`${pkg}/`));
      return files.length && files.every((file) => deletedFiles.has(file))
        ? [[`${pkg}/`, files] as const]
        : [];
    }),
  );
  for (const files of packageDeletes.values()) for (const file of files) deletedFiles.delete(file);

  const plan: FlowPlan = {
    steps: moves.map((move) => ({ op: "mv" as const, from: move.from, to: move.to })),
    writes: textWrites,
    deletes: [...packageDeletes.keys(), ...deletedFiles],
  };

  const write = createWriteHandler({
    ...deps,
    shownLinks: {
      forDocument: async (threadId, documentId) => [
        ...(await deps.shownLinks.forDocument(threadId, documentId)),
        ...shownInCall(bases.get(documentId)?.showing),
      ],
    },
  });

  const syncCtx: ToolHandlerContext = {
    ...ctx,
    signal: signal ?? new AbortController().signal,
  };
  const landed = await flush(write, call, syncCtx, plan, bases, { preFailed, binaryWrites });

  // Update in-memory sync state ONLY for changes that actually landed.
  const moveByTo = new Map(moves.map((move) => [move.to, move]));

  for (const item of landed) {
    if (item.change.failed) continue;
    const diskPath = item.sourcePath ?? item.change.path;
    if (item.change.change === "moved" || item.change.change === "copied") {
      const move = moveByTo.get(diskPath);
      if (move) {
        // If Flow copied, the shell still removed the source. Clearing its entry lets the next pull restore it.
        delete state.entries[move.from];
        state.entries[move.to] = {
          ...move.entry,
          // If content also changed, keep old size/mtimeNs until the content write succeeds below.
          size: move.contentChanged ? move.entry.size : move.afterStat.size,
          mtimeNs: move.contentChanged ? move.entry.mtimeNs : move.afterStat.mtimeNs,
          ino: move.afterStat.ino,
        };
      }
    } else if (item.change.change === "deleted") {
      for (const file of packageDeletes.get(diskPath) ?? [diskPath]) {
        if (Object.hasOwn(state.entries, file)) {
          delete state.entries[file];
        }
      }
    } else if (item.change.change === "edited" || item.change.change === "created") {
      const textMeta = textWriteMeta.get(diskPath);
      if (textMeta) {
        state.entries[diskPath] = {
          documentId: textMeta.existing?.documentId ?? "",
          kind: "text",
          size: textMeta.stat.size,
          mtimeNs: textMeta.stat.mtimeNs,
          ino: textMeta.stat.ino,
        };
      }
    }
  }

  for (const [relPath, bin] of succeededBinaries) {
    state.entries[relPath] = {
      documentId: bin.documentId,
      kind: "binary",
      storageUrl: bin.storageUrl,
      size: bin.stat.size,
      mtimeNs: bin.stat.mtimeNs,
      ino: bin.stat.ino,
    };
  }

  const evidence = mergedEvidence(landed, bases);
  return {
    files: landed.map((item) => item.change),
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
      await taskManager.withChatSyncLock(chatId, async () => {
        await pullSpaceIntoSandbox(deps, call, ctx, activeLease, chatId, bases);
      });

      // 2. Run via SandboxTaskManager (takes ownership of releasing lease).
      leaseOwnedByTaskManager = true;
      const started = await taskManager.start({
        writerId,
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
      const instructionTargets = landedBashInstructionTargets(
        (started.output.files ?? []).map((change) => ({ change })),
      );
      return {
        output: started.output,
        ...(started.evidence ? { evidence: started.evidence } : {}),
        ...(instructionTargets.length > 0 ? { instructionTargets } : {}),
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
