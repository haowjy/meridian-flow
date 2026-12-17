import { randomUUID } from "node:crypto";
import type { LinkShowing, ObservationFrontier } from "@meridian/agent-edit/integration";
import type { DocumentId, ThreadId, TurnId, UserId } from "@meridian/contracts";
import { isReservedCommentPath } from "@meridian/contracts/address";
import { AGENTS_ROOT, LEGACY_AGENTS_ROOT } from "@meridian/contracts/agents";
import { documentFileTypeFor, splitExtension } from "@meridian/contracts/protocol";
import type { BashFileChange } from "@meridian/contracts/threads";
import { SandboxEndedError } from "@meridian-flow/runtime/sandbox";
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
import { packTarGz, type TarEntry } from "./tar-gz.js";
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
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_CHAT_WORKSPACES = 10;
const NUL_SNIFF_BYTES = 8 * 1024;
const INLINE_PAYLOAD_LIMIT = 32 * 1024;
const PULL_READ_CONCURRENCY = 16;
const PULL_BATCH_BYTES = 32 * 1024 * 1024;
const PULL_UNKNOWN_SIZE_BYTES = 64 * 1024;

const encoder = new TextEncoder();
const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });
const manifestDecoder = new TextDecoder("utf-8");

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

interface DiskManifest {
  version: 1;
  entries: Record<string, ManifestEntry>;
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

function chatDirFor(lease: ChatLease): string {
  return lease.workspaceSandboxPath.replace(/\/space$/, "");
}

function manifestPathFor(lease: ChatLease): string {
  return `${chatDirFor(lease)}/.flow-sync.json`;
}

async function loadManifest(lease: ChatLease, signal?: AbortSignal): Promise<DiskManifest> {
  const read = await lease.sandbox.readFile(manifestPathFor(lease), {
    maxBytes: MAX_MANIFEST_BYTES,
    signal,
  });
  if (!read.ok) return { version: 1, entries: {} };
  try {
    const parsed = JSON.parse(manifestDecoder.decode(read.bytes)) as Partial<DiskManifest>;
    if (
      parsed &&
      parsed.version === 1 &&
      parsed.entries &&
      typeof parsed.entries === "object" &&
      !Array.isArray(parsed.entries)
    ) {
      return { version: 1, entries: parsed.entries };
    }
  } catch {
    // Corrupt manifest starts clean.
  }
  return { version: 1, entries: {} };
}

async function saveManifest(
  lease: ChatLease,
  manifest: DiskManifest,
  signal?: AbortSignal,
): Promise<void> {
  const bytes = encoder.encode(JSON.stringify(manifest));
  await lease.sandbox.writeFile(manifestPathFor(lease), bytes, signal);
}

/**
 * Runs inside the sandbox `space/` directory after pulling files from Space:
 * 1. Touches `../.last-used` and prunes oldest inactive chat directories under `/workspaces/` beyond MAX_CHAT_WORKSPACES.
 * 2. `lstat`s every newly pulled file so `.flow-sync.json` records its exact `{ size, mtimeNs, ino }`.
 * 3. For files deleted externally in Space, removes them from `space/` ONLY if their disk stat still matches the manifest (preserving unsynced local edits).
 */
const PULL_FINALIZE_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const root = process.cwd();
const arg = process.argv[1];
const reqPath = arg === "@file" ? path.join(root, "..", ".flow-pull-req.json") : null;
const payload = JSON.parse(reqPath ? fs.readFileSync(reqPath, "utf8") : arg);
if (reqPath) { try { fs.unlinkSync(reqPath); } catch {} }

const chatDir = path.join(root, "..");
const workspacesDir = path.join(chatDir, "..");
try { fs.writeFileSync(path.join(chatDir, ".last-used"), ""); } catch {}

const activeSet = new Set(payload.active || []);
const maxWorkspaces = payload.maxWorkspaces || 10;
try {
  const dirs = fs.readdirSync(workspacesDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  if (dirs.length > maxWorkspaces) {
    const candidates = [];
    for (const d of dirs) {
      if (activeSet.has(d.name)) continue;
      const full = path.join(workspacesDir, d.name);
      let mtime = 0;
      try {
        mtime = fs.statSync(path.join(full, ".last-used")).mtimeMs;
      } catch {
        try { mtime = fs.statSync(full).mtimeMs; } catch {}
      }
      candidates.push({ name: d.name, full, mtime });
    }
    candidates.sort((a, b) => a.mtime - b.mtime);
    let excess = dirs.length - maxWorkspaces;
    for (const c of candidates) {
      if (excess <= 0) break;
      try { fs.rmSync(c.full, { recursive: true, force: true }); excess -= 1; } catch {}
    }
  }
} catch {}

const stats = [];
for (const rel of payload.written || []) {
  try {
    const st = fs.lstatSync(path.join(root, rel), { bigint: true });
    if (st.isFile()) {
      stats.push([rel, Number(st.size), st.mtimeNs.toString(), st.ino.toString()]);
    }
  } catch {}
}

for (const item of payload.removed || []) {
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

process.stdout.write(JSON.stringify(stats));
`.trim();

/**
 * `lstat`s a list of relative paths inside `space/` to check whether tracked files have
 * unsynced local edits before overwriting them during pull.
 */
const STAT_CHECK_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const root = process.cwd();
const arg = process.argv[1];
const reqPath = arg === "@file" ? path.join(root, "..", ".flow-stat-req.json") : null;
const relPaths = JSON.parse(reqPath ? fs.readFileSync(reqPath, "utf8") : arg);
if (reqPath) { try { fs.unlinkSync(reqPath); } catch {} }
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
 * Post-exec scan inside `space/` against `../.flow-sync.json`:
 * 1. Explicitly `lstat`s every tracked path from `.flow-sync.json`, even inside ignored folders or `.flowignore`.
 * 2. Walks `space/`, skipping ignored directories/patterns ONLY for untracked paths.
 * Outputs `{ tracked: Record<string, null | "other" | [size, mtimeNs, ino]>, untracked: [rel, size, mtimeNs, ino][] }`.
 */
const AFTER_EXEC_SCAN_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const IGNORED_NAMES = new Set([
  ".git", "node_modules", "target", ".venv", "dist", "build", "__pycache__",
  ".cache", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".npm", ".pnpm-store",
  ".yarn", ".next", ".turbo", ".parcel-cache", ".tox", ".eggs", ".DS_Store",
  ".keep", ".comments"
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
let trackedKeys = [];
try {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "..", ".flow-sync.json"), "utf8"));
  if (manifest && manifest.entries && typeof manifest.entries === "object") {
    trackedKeys = Object.keys(manifest.entries);
  }
} catch {}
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

async function execNodeScript(
  lease: ChatLease,
  script: string,
  arg: string | undefined,
  signal?: AbortSignal,
): Promise<string> {
  const argPart = arg !== undefined ? ` ${shellQuote(arg)}` : "";
  let stdout = "";
  let stderr = "";
  let exitCode = 1;
  for await (const chunk of lease.sandbox.exec(
    {
      command: `cd ${shellQuote(lease.paths.cwd)} && node -e ${shellQuote(script)}${argPart}`,
      timeoutSeconds: 15,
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

async function execNodeScriptWithJson(
  lease: ChatLease,
  script: string,
  payload: unknown,
  overflowFilename: string,
  signal?: AbortSignal,
): Promise<string> {
  const json = JSON.stringify(payload);
  let arg = json;
  if (json.length > INLINE_PAYLOAD_LIMIT) {
    await lease.sandbox.writeFile(
      `${chatDirFor(lease)}/${overflowFilename}`,
      encoder.encode(json),
      signal,
    );
    arg = "@file";
  }
  return execNodeScript(lease, script, arg, signal);
}

async function scanAfterExec(lease: ChatLease, signal?: AbortSignal): Promise<AfterExecScan> {
  const stdout = await execNodeScript(lease, AFTER_EXEC_SCAN_SCRIPT, undefined, signal);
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
  manifest: DiskManifest,
  bases: Map<string, Base>,
): Promise<void> {
  const { port } = call.context;
  const { principal } = call;
  const seenPaths = new Set<string>();
  const writtenPaths: string[] = [];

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

      const prev = manifest.entries[relPath];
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

  // Check disk stats for tracked files whose Space metadata changed so we never clobber unsynced local edits.
  const trackedToCheck = candidates.filter((c) => c.prev !== undefined).map((c) => c.relPath);
  const diskStats: Record<string, [number, string, string] | null> = {};
  if (trackedToCheck.length > 0) {
    const raw = await execNodeScriptWithJson(
      lease,
      STAT_CHECK_SCRIPT,
      trackedToCheck,
      ".flow-stat-req.json",
      ctx.signal,
    );
    Object.assign(
      diskStats,
      JSON.parse(raw || "{}") as Record<string, [number, string, string] | null>,
    );
  }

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

  // Batches bound server memory: a Space's binaries can far exceed what one archive should hold.
  for (const batch of batchBySize(toPull)) {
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

    const archive = await packTarGz(
      landedFiles.map((item): TarEntry => ({ path: item.relPath, bytes: item.bytes })),
    );
    let stderr = "";
    let exitCode = 1;
    for await (const chunk of lease.sandbox.exec(
      {
        command: `tar -xzf - -C ${shellQuote(lease.paths.cwd)}`,
        stdin: archive,
        timeoutSeconds: 60,
      },
      ctx.signal,
    )) {
      if (chunk.type === "stderr") stderr += chunk.data;
      else if (chunk.type === "exit") exitCode = chunk.code;
    }
    if (exitCode !== 0) {
      throw new Error(
        `Failed to unpack Space archive in sandbox (exit ${exitCode}): ${stderr.trim()}`,
      );
    }

    for (const item of landedFiles) {
      if (item.base) {
        bases.set(item.base.documentId, item.base.base);
      }
      manifest.entries[item.relPath] = item.manifestEntry;
      writtenPaths.push(item.relPath);
    }
  }

  const removedFromSpace: { path: string; size: number; mtimeNs: string; ino: string }[] = [];
  for (const [relPath, entry] of Object.entries(manifest.entries)) {
    if (!seenPaths.has(relPath)) {
      removedFromSpace.push({
        path: relPath,
        size: entry.size,
        mtimeNs: entry.mtimeNs,
        ino: entry.ino,
      });
      delete manifest.entries[relPath];
    }
  }

  const active = [...new Set([chatId, ...lease.activeChatIds()])];
  const statsJson = await execNodeScriptWithJson(
    lease,
    PULL_FINALIZE_SCRIPT,
    {
      active,
      maxWorkspaces: MAX_CHAT_WORKSPACES,
      written: writtenPaths,
      removed: removedFromSpace,
    },
    ".flow-pull-req.json",
    ctx.signal,
  );
  const rows = JSON.parse(statsJson || "[]") as [string, number, string, string][];
  for (const [relPath, size, mtimeNs, ino] of rows) {
    const entry = manifest.entries[relPath];
    if (entry) {
      entry.size = size;
      entry.mtimeNs = mtimeNs;
      entry.ino = ino;
    }
  }

  await saveManifest(lease, manifest, ctx.signal);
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
  projectId: string,
  bases: Map<string, Base>,
  signal?: AbortSignal,
): Promise<SandboxTaskSyncOutcome> {
  // Reload the latest persisted manifest inside the per-chat sync lock so concurrent bash calls
  // that landed while this command ran are preserved in the baseline.
  const manifest = await loadManifest(lease, signal);
  const scan = await scanAfterExec(lease, signal);

  const missingTracked: string[] = [];
  const modified: { path: string; stat: StatEntry; entry: ManifestEntry }[] = [];

  for (const [relPath, entry] of Object.entries(manifest.entries)) {
    const state = scan.tracked.get(relPath);
    if (!state || state.status === "missing") {
      missingTracked.push(relPath);
    } else if (state.status === "file") {
      if (
        state.stat.size !== entry.size ||
        state.stat.mtimeNs !== entry.mtimeNs ||
        state.stat.ino !== entry.ino
      ) {
        modified.push({ path: relPath, stat: state.stat, entry });
      }
    }
    // status === "other" (e.g. symlink replacing a tracked file): leave tracked entry alone, do not delete.
  }

  // Detect moves by matching inode of a newly created regular file to a missing tracked file.
  const missingByIno = new Map<string, string[]>();
  for (const relPath of missingTracked) {
    const ino = manifest.entries[relPath]?.ino;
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
      const entry = manifest.entries[fromPath];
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

  // Enforce batch cap before reading/syncing (without touching .flow-sync.json).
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

  for (const { path: relPath, stat, existing } of toWrite) {
    const read = await lease.sandbox.readFile(`${lease.workspaceSandboxPath}/${relPath}`, {
      maxBytes: MAX_BATCH_BYTES,
      signal,
    });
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
      const files = Object.keys(manifest.entries).filter((file) => file.startsWith(`${pkg}/`));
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

  // Update .flow-sync.json ONLY for changes that actually landed.
  let manifestDirty = false;
  const moveByTo = new Map(moves.map((move) => [move.to, move]));

  for (const item of landed) {
    if (item.change.failed) continue;
    const diskPath = item.sourcePath ?? item.change.path;
    if (item.change.change === "moved" || item.change.change === "copied") {
      const move = moveByTo.get(diskPath);
      if (move) {
        // If Flow copied, the shell still removed the source. Clearing its entry lets the next pull restore it.
        delete manifest.entries[move.from];
        manifest.entries[move.to] = {
          ...move.entry,
          // If content also changed, keep old size/mtimeNs until the content write succeeds below.
          size: move.contentChanged ? move.entry.size : move.afterStat.size,
          mtimeNs: move.contentChanged ? move.entry.mtimeNs : move.afterStat.mtimeNs,
          ino: move.afterStat.ino,
        };
        manifestDirty = true;
      }
    } else if (item.change.change === "deleted") {
      for (const file of packageDeletes.get(diskPath) ?? [diskPath]) {
        if (Object.hasOwn(manifest.entries, file)) {
          delete manifest.entries[file];
          manifestDirty = true;
        }
      }
    } else if (item.change.change === "edited" || item.change.change === "created") {
      const textMeta = textWriteMeta.get(diskPath);
      if (textMeta) {
        manifest.entries[diskPath] = {
          documentId: textMeta.existing?.documentId ?? "",
          kind: "text",
          size: textMeta.stat.size,
          mtimeNs: textMeta.stat.mtimeNs,
          ino: textMeta.stat.ino,
        };
        manifestDirty = true;
      }
    }
  }

  for (const [relPath, bin] of succeededBinaries) {
    manifest.entries[relPath] = {
      documentId: bin.documentId,
      kind: "binary",
      storageUrl: bin.storageUrl,
      size: bin.stat.size,
      mtimeNs: bin.stat.mtimeNs,
      ino: bin.stat.ino,
    };
    manifestDirty = true;
  }

  if (manifestDirty) {
    await saveManifest(lease, manifest, signal);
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

      // 1. Sync-In: serialized per chat so concurrent bash calls never race on .flow-sync.json.
      await taskManager.withChatSyncLock(chatId, async () => {
        const manifest = await loadManifest(activeLease, ctx.signal);
        await pullSpaceIntoSandbox(deps, call, ctx, activeLease, chatId, manifest, bases);
      });

      // 2. Run via SandboxTaskManager (takes ownership of releasing lease).
      leaseOwnedByTaskManager = true;
      const started = await taskManager.start({
        writerId,
        threadId: chatId,
        turnId: ctx.turnId as TurnId,
        toolCallId: ctx.toolCallId ?? randomUUID(),
        command: input.command,
        execCommand: `cd ${shellQuote(activeLease.paths.cwd)} && ${input.command}`,
        lease: activeLease,
        syncOut: (signal) => {
          commandRan = true;
          return pushSandboxToSpace(deps, call, ctx, activeLease, projectId, bases, signal);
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
      const canRetry =
        attempt === 0 && !commandRan && error instanceof SandboxEndedError && !ctx.signal.aborted;
      if (canRetry) {
        if (lease) {
          await lease.invalidate();
          if (!leaseOwnedByTaskManager) await lease.release();
        }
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
