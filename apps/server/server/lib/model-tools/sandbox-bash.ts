import { randomUUID } from "node:crypto";
import type { LinkShowing, ObservationFrontier } from "@meridian/agent-edit/integration";
import type { DocumentId, ThreadId, UserId } from "@meridian/contracts";
import { isReservedCommentPath } from "@meridian/contracts/address";
import { documentFileTypeFor, splitExtension } from "@meridian/contracts/protocol";
import type { BashFileChange, BashResult } from "@meridian/contracts/threads";
import { normalizeMime, sniffMime } from "../../domains/file-intake/mime.js";
import type { ChatLease, SandboxHost, ToolHandlerContext } from "../../domains/runtime/index.js";
import {
  createObjectStorageUrl,
  objectStoreKeyFromStorageUrl,
} from "../../domains/storage/index.js";
import { type Base, flush, mergedEvidence, shownInCall } from "./bash-flush.js";
import { createWriteHandler, resolveDocumentAddress } from "./document-tools.js";
import { documentGrant } from "./file-access.js";
import type { FlowPlan } from "./mini-bash-fs.js";
import { readDocument } from "./read-document.js";
import { isToolError, type ToolCall, type ToolWiringDeps, toolError } from "./tool-context.js";

const MAX_SANDBOX_TIMEOUT_MS = 300_000;
const OUTPUT_CAP_BYTES = 256 * 1024;
const MAX_CHANGED_FILES = 500;
const MAX_BATCH_BYTES = 100 * 1024 * 1024;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const NUL_SNIFF_BYTES = 8 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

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
  mtimeMs: number;
}

interface WorkspaceManifest {
  sandboxId: string;
  files: Map<string, ManifestEntry>;
}

interface StatEntry {
  size: number;
  mtimeMs: number;
  mtimeNs: string;
}

const manifestsByHost = new WeakMap<SandboxHost, Map<string, WorkspaceManifest>>();

function getWorkspaceManifest(
  host: SandboxHost,
  writerId: UserId,
  chatId: ThreadId,
  sandboxId: string,
): WorkspaceManifest {
  let perHost = manifestsByHost.get(host);
  if (!perHost) {
    perHost = new Map();
    manifestsByHost.set(host, perHost);
  }
  const key = `${writerId}:${chatId}`;
  const existing = perHost.get(key);
  if (existing && existing.sandboxId === sandboxId) return existing;
  const created: WorkspaceManifest = { sandboxId, files: new Map() };
  perHost.set(key, created);
  return created;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Cross-platform pruned stat walk run inside the sandbox workspace.
 * Ignores common build/dependency/cache folders, `.keep`, `.comments`, and `.flowignore` patterns.
 * Outputs a JSON array of `[relPath, sizeBytes, mtimeMs, mtimeNs]`.
 */
const STAT_WALK_SCRIPT = `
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
const rules = loadFlowIgnore(root);
function isIgnored(rel, name, isDir) {
  if (IGNORED_NAMES.has(name)) return true;
  if (isDir && name.startsWith(".") && name !== ".context" && name !== ".meridian") return true;
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue;
    if (r.hasSlash ? r.re.test(rel) : r.re.test(name)) return true;
  }
  return false;
}
const out = [];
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
    } else if (entry.isFile()) {
      try {
        const st = fs.lstatSync(full, { bigint: true });
        out.push([rel, Number(st.size), Number(st.mtimeNs / 1000000n), st.mtimeNs.toString()]);
      } catch {}
    }
  }
}
walk(root, "");
process.stdout.write(JSON.stringify(out));
`.trim();

async function statWalk(lease: ChatLease, signal?: AbortSignal): Promise<Map<string, StatEntry>> {
  let stdout = "";
  let stderr = "";
  let exitCode = 1;
  for await (const chunk of lease.sandbox.exec(
    {
      command: `cd ${shellQuote(lease.paths.cwd)} && node -e ${shellQuote(STAT_WALK_SCRIPT)}`,
      timeoutSeconds: 15,
    },
    signal,
  )) {
    if (chunk.type === "stdout") stdout += chunk.data;
    else if (chunk.type === "stderr") stderr += chunk.data;
    else if (chunk.type === "exit") exitCode = chunk.code;
  }
  if (exitCode !== 0) {
    throw new Error(`Sandbox stat walk failed (exit ${exitCode}): ${stderr.trim()}`);
  }
  const rows = JSON.parse(stdout || "[]") as [string, number, number, string][];
  const map = new Map<string, StatEntry>();
  for (const [relPath, size, mtimeMs, mtimeNs] of rows) {
    map.set(relPath, { size, mtimeMs, mtimeNs });
  }
  return map;
}

class BoundedOutput {
  private readonly chunks: string[] = [];
  private bytes = 0;
  private truncatedBytes = 0;

  append(text: string): void {
    if (!text) return;
    const len = encoder.encode(text).byteLength;
    if (this.bytes >= OUTPUT_CAP_BYTES) {
      this.truncatedBytes += len;
      return;
    }
    if (this.bytes + len <= OUTPUT_CAP_BYTES) {
      this.chunks.push(text);
      this.bytes += len;
      return;
    }
    const remaining = OUTPUT_CAP_BYTES - this.bytes;
    const slice = text.slice(0, remaining);
    this.chunks.push(slice);
    this.bytes += encoder.encode(slice).byteLength;
    this.truncatedBytes += len - encoder.encode(slice).byteLength;
  }

  toString(): string {
    const joined = this.chunks.join("");
    if (this.truncatedBytes <= 0) return joined;
    return `${joined}\n[... truncated ${this.truncatedBytes} bytes; narrow the command or redirect to a file ...]`;
  }
}

function isBinaryFile(path: string, bytes: Uint8Array): boolean {
  if (bytes.byteLength > MAX_TEXT_BYTES) return true;
  const dot = path.lastIndexOf(".");
  if (dot !== -1 && BINARY_EXTENSIONS.has(path.slice(dot).toLowerCase())) return true;
  const sniffLen = Math.min(bytes.byteLength, NUL_SNIFF_BYTES);
  for (let i = 0; i < sniffLen; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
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

async function pullSpaceIntoSandbox(
  deps: ToolWiringDeps,
  call: ToolCall,
  ctx: ToolHandlerContext,
  lease: ChatLease,
  manifest: WorkspaceManifest,
  bases: Map<string, Base>,
): Promise<void> {
  const { port } = call.context;
  const { principal } = call;
  const seenPaths = new Set<string>();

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

      const prev = manifest.files.get(relPath);
      const sandboxPath = `${lease.workspaceSandboxPath}/${relPath}`;

      if (entry.editable) {
        const unchanged =
          prev &&
          prev.kind === "text" &&
          prev.documentId === entry.documentId &&
          entry.updatedAt !== undefined &&
          prev.updatedAt === entry.updatedAt;
        if (unchanged) continue;

        const resolved = await resolveDocumentAddress(call.context, "read", relPath);
        if (isToolError(resolved)) continue;
        const grant = await documentGrant(deps, principal, "read", resolved, "read");
        if (isToolError(grant)) continue;
        const outcome = await readDocument(deps, grant, resolved, { hostRead: "text" }, ctx);
        if (outcome.isError || outcome.text === undefined) continue;

        const bytes = encoder.encode(outcome.text);
        await lease.sandbox.writeFile(sandboxPath, bytes, ctx.signal);
        const base: Base = {
          ...(outcome.frontier ? { frontier: outcome.frontier } : {}),
          ...(outcome.showing ? { showing: outcome.showing } : {}),
        };
        if (base.frontier || base.showing) {
          bases.set(resolved.documentId, base);
        }
        manifest.files.set(relPath, {
          documentId: resolved.documentId,
          kind: "text",
          ...(outcome.frontier ? { baseFrontier: outcome.frontier } : {}),
          ...(outcome.showing ? { showing: outcome.showing } : {}),
          ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
          size: bytes.byteLength,
          mtimeMs: 0,
        });
      } else {
        const ref = await port.stat(relPath);
        if (!ref.ok || ref.value.kind !== "binary") continue;
        const storageUrl = ref.value.storageUrl;
        const unchanged =
          prev &&
          prev.kind === "binary" &&
          prev.documentId === entry.documentId &&
          prev.storageUrl === storageUrl &&
          entry.updatedAt !== undefined &&
          prev.updatedAt === entry.updatedAt;
        if (unchanged) continue;

        const key = objectStoreKeyFromStorageUrl(storageUrl);
        if (!key) continue;
        const stored = await deps.objectStore.get(key);
        if (!stored.ok) continue;

        await lease.sandbox.writeFile(sandboxPath, stored.value.bytes, ctx.signal);
        manifest.files.set(relPath, {
          documentId: entry.documentId,
          kind: "binary",
          storageUrl,
          ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
          size: stored.value.bytes.byteLength,
          mtimeMs: 0,
        });
      }
    }
  }

  await walkSpace("");

  // Remove files that were previously pulled from Space but no longer exist in Space.
  const removedFromSpace: string[] = [];
  for (const path of manifest.files.keys()) {
    if (!seenPaths.has(path)) {
      manifest.files.delete(path);
      removedFromSpace.push(path);
    }
  }
  if (removedFromSpace.length > 0) {
    const rmArgs = removedFromSpace.map(shellQuote).join(" ");
    for await (const _chunk of lease.sandbox.exec(
      {
        command: `cd ${shellQuote(lease.paths.cwd)} && rm -f -- ${rmArgs}`,
        timeoutSeconds: 15,
      },
      ctx.signal,
    )) {
      // Drain stream to completion.
    }
  }
}

export async function runSandboxBash(
  deps: ToolWiringDeps,
  call: ToolCall,
  ctx: ToolHandlerContext,
  input: { command: string; timeoutMs: number },
) {
  const sandboxHost = deps.sandboxHost;
  if (!sandboxHost) throw new Error("runSandboxBash requires sandboxHost");

  const thread = call.context.resolution.thread;
  const writerId = thread.userId as UserId;
  const chatId = thread.id as ThreadId;
  const projectId = thread.projectId;

  const lease = await sandboxHost.openChat(writerId, chatId, ctx.signal);
  try {
    const manifest = getWorkspaceManifest(sandboxHost, writerId, chatId, lease.sandbox.id);
    const bases = new Map<string, Base>();

    // 1. Sync-In: pull new/changed Space text & binary docs into sandbox workspace.
    await pullSpaceIntoSandbox(deps, call, ctx, lease, manifest, bases);

    // 2. Pre-exec pruned stat snapshot.
    const beforeSnapshot = await statWalk(lease, ctx.signal);
    for (const [relPath, stat] of beforeSnapshot) {
      const entry = manifest.files.get(relPath);
      if (entry) {
        entry.size = stat.size;
        entry.mtimeMs = stat.mtimeMs;
      }
    }

    // 3. Execute command in workspace cwd with bounded output.
    const clampedTimeoutMs = Math.min(Math.max(1_000, input.timeoutMs), MAX_SANDBOX_TIMEOUT_MS);
    const timeoutSeconds = Math.ceil(clampedTimeoutMs / 1000);
    const stdoutBuf = new BoundedOutput();
    const stderrBuf = new BoundedOutput();
    let exitCode = 1;

    for await (const chunk of lease.sandbox.exec(
      {
        command: `cd ${shellQuote(lease.paths.cwd)} && ${input.command}`,
        timeoutSeconds,
      },
      ctx.signal,
    )) {
      if (chunk.type === "stdout") stdoutBuf.append(chunk.data);
      else if (chunk.type === "stderr") stderrBuf.append(chunk.data);
      else if (chunk.type === "exit") exitCode = chunk.code;
    }

    if (ctx.signal.aborted) return toolError({ message: "bash was stopped." });

    // 4. Post-exec pruned stat walk and diff.
    const afterSnapshot = await statWalk(lease, ctx.signal);

    const changed: { path: string; stat: StatEntry }[] = [];
    for (const [relPath, after] of afterSnapshot) {
      const before = beforeSnapshot.get(relPath);
      if (!before || before.size !== after.size || before.mtimeNs !== after.mtimeNs) {
        changed.push({ path: relPath, stat: after });
      }
    }
    changed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const deleted: string[] = [];
    for (const relPath of manifest.files.keys()) {
      if (!afterSnapshot.has(relPath)) {
        deleted.push(relPath);
      }
    }
    deleted.sort();

    // 5. Enforce batch cap before reading/syncing.
    const totalChangedFiles = changed.length + deleted.length;
    const totalChangedBytes = changed.reduce((sum, item) => sum + item.stat.size, 0);
    if (totalChangedFiles > MAX_CHANGED_FILES || totalChangedBytes > MAX_BATCH_BYTES) {
      const folder = largestTopLevelFolder(
        changed.map((item) => ({ path: item.path, size: item.stat.size })),
        deleted,
      );
      const folderLabel = folder === "." ? "workspace root" : `${folder}/`;
      const refusal = `Skipped syncing ${totalChangedFiles} changed files (${formatMiB(totalChangedBytes)}) — exceeds batch cap (${MAX_CHANGED_FILES} files / ${formatMiB(MAX_BATCH_BYTES)}). Largest top-level folder: ${folderLabel}. Add generated folders to .flowignore or remove them.`;
      stderrBuf.append(stderrBuf.toString() ? `\n${refusal}` : refusal);
      const output: BashResult = {
        exitCode,
        stdout: stdoutBuf.toString(),
        stderr: stderrBuf.toString(),
        files: [{ change: "edited", path: folder === "." ? "." : `${folder}/`, failed: refusal }],
      };
      return { output };
    }

    // 6. Classify and flush changed/deleted files back to Space.
    const textWrites: FlowPlan["writes"] = [];
    const binaryChanges: BashFileChange[] = [];

    for (const { path: relPath, stat } of changed) {
      const existing = manifest.files.get(relPath);
      const read = await lease.sandbox.readFile(`${lease.workspaceSandboxPath}/${relPath}`, {
        maxBytes: MAX_BATCH_BYTES,
        signal: ctx.signal,
      });
      if (!read.ok) {
        binaryChanges.push({
          change: existing ? "edited" : "created",
          path: relPath,
          failed:
            read.reason === "too_large" ? "file exceeds 100 MB limit" : "file vanished before sync",
        });
        continue;
      }

      if (isBinaryFile(relPath, read.bytes)) {
        const mimeType = await detectBinaryMime(relPath, read.bytes);
        const fileType = documentFileTypeFor({ filetype: null, mimeType }) ?? "binary";
        const key = `sandbox/${projectId}/${randomUUID()}`;
        const put = await deps.objectStore.put(key, read.bytes, mimeType);
        if (!put.ok) {
          binaryChanges.push({
            change: existing ? "edited" : "created",
            path: relPath,
            failed: put.error.message,
          });
          continue;
        }
        const storageUrl = createObjectStorageUrl(key);
        const basename = relPath.slice(relPath.lastIndexOf("/") + 1);
        const written = await call.context.port.writeBinary(relPath, {
          fileType,
          storageUrl,
          mimeType,
          sizeBytes: read.bytes.byteLength,
          filename: splitExtension(basename),
        });
        if (!written.ok) {
          binaryChanges.push({
            change: existing ? "edited" : "created",
            path: relPath,
            failed: ("message" in written.error && written.error.message) || written.error.code,
          });
          continue;
        }
        manifest.files.set(relPath, {
          documentId: written.value.documentId,
          kind: "binary",
          storageUrl,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
        binaryChanges.push({
          change: existing ? "edited" : "created",
          path: written.value.uri || relPath,
        });
      } else {
        const text = decoder.decode(read.bytes);
        if (existing?.kind === "text" && (existing.baseFrontier || existing.showing)) {
          bases.set(existing.documentId, {
            ...(existing.baseFrontier ? { frontier: existing.baseFrontier } : {}),
            ...(existing.showing ? { showing: existing.showing } : {}),
          });
        }
        textWrites.push({
          path: relPath,
          text,
          documentId: existing?.kind === "text" ? existing.documentId : null,
        });
      }
    }

    const plan: FlowPlan = {
      steps: [],
      writes: textWrites,
      deletes: deleted,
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

    const landed = await flush(write, call, ctx, plan, bases);

    // Update manifest for deleted files that succeeded, and invalidate updatedAt for written text files
    // so the next call refreshes their new Loro frontier and updatedAt.
    for (const item of landed) {
      if (item.change.failed) continue;
      if (item.change.change === "deleted") {
        manifest.files.delete(item.change.path);
      } else if (item.change.change === "edited" || item.change.change === "created") {
        const existing = manifest.files.get(item.change.path);
        if (existing) {
          existing.updatedAt = undefined;
        }
      }
    }

    const output: BashResult = {
      exitCode,
      stdout: stdoutBuf.toString(),
      stderr: stderrBuf.toString(),
      files: [...landed.map((item) => item.change), ...binaryChanges],
    };
    const evidence = mergedEvidence(landed, bases);
    return { output, ...(evidence ? { evidence } : {}) };
  } finally {
    await lease.release();
  }
}
