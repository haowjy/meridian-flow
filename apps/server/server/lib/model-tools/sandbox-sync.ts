import { createHash } from "node:crypto";
import type { LinkShowing, ObservationFrontier } from "@meridian/agent-edit/integration";
import type { DocumentId, ThreadId } from "@meridian/contracts";
import { isReservedCommentPath, parseToolAddress } from "@meridian/contracts/address";
import {
  type DocumentFileType,
  documentFileTypeFor,
  fileKindOf,
  idHex,
  sourceAddress,
  splitExtension,
  storedExtensionMime,
  textEncodingOf,
} from "@meridian/contracts/protocol";
import type { BashFileChange } from "@meridian/contracts/threads";
import { ROOT, segmentOf, type TreeNode } from "@meridian/project-tree";
import type { Sandbox } from "@meridian-flow/runtime/sandbox";
import { joinPath } from "../../domains/context/index.js";
import { normalizeMime, sniffMime } from "../../domains/file-intake/mime.js";
import type {
  ChatLease,
  SandboxTaskSyncOutcome,
  ToolHandlerContext,
} from "../../domains/runtime/index.js";
import { objectStoreKeyFromStorageUrl } from "../../domains/storage/index.js";
import {
  type Base,
  type FlushBinaryWrite,
  flush,
  mergedEvidence,
  shownInCall,
} from "./bash-flush.js";
import { diskNamesOf } from "./disk-names.js";
import {
  createBinaryWriteHandler,
  createWriteHandler,
  resolveDocumentAddress,
} from "./document-tools.js";
import { documentGrant } from "./file-access.js";
import type { FlowPlan } from "./mini-bash-fs.js";
import { readDocument } from "./read-document.js";
import {
  bulkReadSandboxFiles,
  execNodeScript,
  framePullApplyStdin,
  PULL_APPLY_SCRIPT,
  preparePull,
  type StampedPath,
  type StatEntry,
  scanAfterExec,
} from "./sandbox-fs-scripts.js";
import { areaOfPath } from "./shown-paths.js";
import { packTar, packTarGz, type TarEntry } from "./tar-gz.js";
import { isToolError, type ToolCall, type ToolWiringDeps } from "./tool-context.js";

const MAX_CHANGED_FILES = 500;
const MAX_BATCH_BYTES = 100 * 1024 * 1024;
const MAX_CHAT_WORKSPACES = 10;
const PULL_READ_CONCURRENCY = 16;
const PULL_BATCH_BYTES = 32 * 1024 * 1024;
const PULL_UNKNOWN_SIZE_BYTES = 64 * 1024;

const encoder = new TextEncoder();
// A text file round-trips byte for byte, so a leading byte-order mark stays in its text.
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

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

/** True when a `port.list` entry belongs to the Space tree rather than comments or synthetic `.meridian` mounts. */
function isSpaceTreeEntry(uri: string): boolean {
  if (isReservedCommentPath(uri)) return false;
  const parsed = parseToolAddress(uri);
  if (!parsed || parsed.mount.kind !== "space") return false;
  return parsed.path !== ".meridian/works" && parsed.path !== ".meridian/chats";
}

export async function pullSpaceIntoSandbox(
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

    const entries = listed.value.entries.filter((entry) => isSpaceTreeEntry(entry.uri));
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
 * Where the tree has each tracked document now, read in one pass: a file the sandbox tracks is
 * written by id, so a writer's move is followed and a trashed node can be moved back before the
 * write. Null when the tree couldn't be read.
 */
async function readPlaces(
  call: ToolCall,
  ids: readonly string[],
): Promise<Map<string, Placed> | null> {
  const empty = new Map<string, Placed>();
  // Every sandbox path is relative to the Space root, so they share one tree.
  const area = areaOfPath("x")?.area;
  if (area === undefined || ids.length === 0) return empty;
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
      return byId;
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

export async function pushSandboxToSpace(
  deps: ToolWiringDeps,
  call: ToolCall,
  ctx: ToolHandlerContext,
  lease: ChatLease,
  chatId: ThreadId,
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
  const written = new Map<
    string,
    { kind: "text" | "binary"; stat: StatEntry; hash: string; documentId?: string }
  >();
  /** Disk files whose bytes equal their baseline: only the stat moves forward. */
  const touched = new Map<string, StatEntry>();
  const preFailed: BashFileChange[] = [];
  const binaryWrites: FlushBinaryWrite[] = [];

  /** A restore's pinned source path, shown to the model as the address the file had. */
  const trashedFrom = new Map<string, string>();

  const queueBinaryWrite = (
    relPath: string,
    bytes: Uint8Array,
    kind: { mimeType: string; fileType: DocumentFileType },
    stat: StatEntry,
    hash: string,
    change: BashFileChange["change"],
    known?: { documentId: string; address: string },
  ) => {
    const address = known?.address ?? relPath;
    diskOf.set(relPath, relPath);
    written.set(relPath, {
      kind: "binary",
      stat,
      hash,
      ...(known ? { documentId: known.documentId } : {}),
    });
    binaryWrites.push({
      command: {
        address,
        bytes,
        mimeType: kind.mimeType,
        fileType: kind.fileType,
        ...(known ? { documentId: known.documentId } : { mergeSameKind: true }),
      },
      change: { change, path: relPath },
    });
  };

  for (const { path: relPath, stat, documentId, move } of toRead) {
    const place = documentId ? places.get(documentId) : undefined;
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
        queueBinaryWrite(
          relPath,
          bytes,
          { mimeType, fileType: documentFileTypeFor({ filetype: null, mimeType }) ?? "binary" },
          stat,
          hash,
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
        written.set(relPath, { kind: "text", stat, hash, documentId });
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
      queueBinaryWrite(relPath, bytes, kind.value, stat, hash, "created");
      continue;
    }
    diskOf.set(relPath, relPath);
    textWrites.push({ path: relPath, text: utf8.decode(bytes), documentId: null });
    written.set(relPath, { kind: "text", stat, hash });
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
    const uri = places.get(idAtDisk.get(file) as string)?.uri;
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
  const binaryWrite = createBinaryWriteHandler(deps);

  const syncCtx: ToolHandlerContext = {
    ...ctx,
    signal: signal ?? new AbortController().signal,
  };
  const landed = await flush(write, call, syncCtx, plan, bases, {
    preFailed,
    binaryWrite,
    binaryWrites,
  });

  // The baseline moves forward ONLY for changes that landed.
  const moveByTo = new Map(moves.map((move) => [move.to, move]));
  for (const file of alreadyGone) state.entries.delete(idAtDisk.get(file) as string);
  for (const [diskPath, stat] of touched) {
    const entry = state.entries.get(
      idAtDisk.get(diskPath) ?? moveByTo.get(diskPath)?.documentId ?? "",
    );
    if (entry) Object.assign(entry, stat);
  }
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
      const id = meta?.documentId ?? item.documentId;
      if (!meta || !id) continue;
      if (meta.kind === "binary") {
        state.entries.set(id, {
          diskPath,
          address: landedAt,
          kind: "binary",
          ...(item.storageUrl ? { storageUrl: item.storageUrl } : {}),
          hash: meta.hash,
          ...meta.stat,
        });
        continue;
      }
      const prev = state.entries.get(id);
      const frontier = item.evidence?.frontier ?? prev?.baseFrontier;
      state.entries.set(id, {
        diskPath,
        address: landedAt,
        kind: "text",
        ...(frontier ? { baseFrontier: frontier } : {}),
        ...(prev?.showing ? { showing: prev.showing } : {}),
        hash: meta.hash,
        ...meta.stat,
      });
    }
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
