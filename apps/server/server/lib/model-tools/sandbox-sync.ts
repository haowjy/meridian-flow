import { createHash } from "node:crypto";
import type { LinkShowing, ObservationFrontier } from "@meridian/agent-edit/integration";
import type { DocumentId, ThreadId } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import {
  type DocumentFileType,
  documentFileTypeFor,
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
import type { Sandbox } from "@meridian-flow/runtime/sandbox";
import { type FileRef, joinPath } from "../../domains/context/index.js";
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
import { createBinaryWriteHandler, createWriteHandler } from "./document-tools.js";
import { documentGrant } from "./file-access.js";
import type { FlowPlan } from "./mini-bash-fs.js";
import { readDocument } from "./read-document.js";
import {
  applyPull,
  bulkReadSandboxFiles,
  planPull,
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
  /** Where the file sits relative to `space/`: its Space path as of the last pull or push. */
  path: string;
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
  /** True once a pull's plan has landed: the disk matches the baseline. */
  initialized: boolean;
  /** Keyed by document id, so a file the Space renames or moves keeps its entry. */
  entries: Map<string, ManifestEntry>;
  /** Ancestor directory path (no trailing slash) -> disk inode, for folder move/delete detection. */
  dirs: Map<string, string>;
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
  const created: ChatSyncState = { initialized: false, entries: new Map(), dirs: new Map() };
  chats.set(chatId, created);
  return { state: created, chats };
}

function ancestorDirsOf(entries: Iterable<ManifestEntry>): Set<string> {
  const dirs = new Set<string>();
  for (const entry of entries) {
    const parts = entry.path.split("/");
    for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join("/"));
  }
  return dirs;
}

function updateTrackedDirs(state: ChatSyncState, updates: Iterable<[string, string]>): void {
  for (const [dir, ino] of updates) state.dirs.set(dir, ino);
  const needed = ancestorDirsOf(state.entries.values());
  for (const dir of state.dirs.keys()) {
    if (!needed.has(dir)) state.dirs.delete(dir);
  }
}

function pinLeaf(path: string, nodeId: string): string {
  const slash = path.lastIndexOf("/");
  const leaf = readSegment(path.slice(slash + 1)).name;
  return `${path.slice(0, slash + 1)}${leaf}~${idHex(nodeId)}`;
}

function rebasePath(
  spacePath: string,
  movedPrefixes: readonly { from: string; to: string }[],
): string {
  let best: { from: string; to: string } | undefined;
  for (const m of movedPrefixes) {
    if (spacePath.startsWith(`${m.from}/`) && (!best || m.from.length > best.from.length)) {
      best = m;
    }
  }
  return best ? `${best.to}${spacePath.slice(best.from.length)}` : spacePath;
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
  path: entry.path,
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

function* batchBySize<T extends { ref: FileRef }>(items: readonly T[]): Generator<T[]> {
  let batch: T[] = [];
  let batchBytes = 0;
  for (const item of items) {
    const size = item.ref.sizeBytes ?? PULL_UNKNOWN_SIZE_BYTES;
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

/** Every sandbox path is relative to the Space root, so the pull and push share its one tree. */
const spaceArea = () => areaOfPath("x")?.area;

/**
 * What the call's sync does besides the command. A pull that couldn't read the Space leaves the
 * command running on what the disk holds, and says so; with no earlier copy, the push is skipped
 * too, since everything the command wrote would land as new files beside the real ones.
 */
export interface PullOutcome {
  push: boolean;
  notice?: string;
}

export async function pullSpaceIntoSandbox(
  deps: ToolWiringDeps,
  call: ToolCall,
  ctx: ToolHandlerContext,
  lease: ChatLease,
  chatId: ThreadId,
  bases: Map<string, Base>,
): Promise<PullOutcome> {
  const { principal } = call;
  const { state, chats } = touchChatSyncState(lease.sandbox, chatId);
  const area = spaceArea();
  const listed = area === undefined ? null : await call.context.port.listFiles(area);
  const activeSet = new Set([chatId, ...lease.activeChatIds()]);
  const evictChats = selectEvictedChats(chats, activeSet);

  // Nothing tracked and no plan landed: whatever is on disk came from a call that saved nothing.
  const fresh = !state.initialized && state.entries.size === 0;
  if (!listed?.ok) {
    if (state.initialized)
      return {
        push: true,
        notice:
          "The Space couldn't be read, so this command ran on the files from the last call: changes made in the Space since then aren't here.",
      };
    await planPull(
      lease,
      { fresh, removed: [], tracked: [], extracts: [], evictChats: [] },
      ctx.signal,
    );
    return {
      push: false,
      notice:
        "The Space couldn't be read, so this command ran in an empty folder, and files it wrote there aren't saved.",
    };
  }

  const files = listed.value.flatMap((ref) => {
    const path = parseToolAddress(ref.uri)?.path;
    return ref.documentId && path ? [{ ref, id: ref.documentId as DocumentId, path }] : [];
  });
  const access =
    files.length > 0
      ? await deps.fileAccess.listAccess(
          principal,
          files.map(({ id }) => id),
        )
      : new Map<DocumentId, { level: string }>();

  interface Incoming {
    id: DocumentId;
    ref: FileRef;
    /** Its Space path now. */
    path: string;
    /** False when only the path changed, so there is nothing to read. */
    contentChanged: boolean;
    prev?: ManifestEntry;
  }
  const incoming: Incoming[] = [];
  const seen = new Set<string>();
  for (const { ref, id, path } of files) {
    if (!access.get(id)?.level) continue;
    seen.add(id);
    const prev = state.entries.get(id);
    const sameVersion =
      prev !== undefined &&
      (ref.kind === "tracked"
        ? prev.kind === "text" && prev.updatedAt === ref.updatedAt
        : prev.kind === "binary" && prev.storageUrl === ref.storageUrl);
    if (sameVersion && prev.path === path) continue;
    incoming.push({ id, ref, path, contentChanged: !sameVersion, ...(prev ? { prev } : {}) });
  }
  const removedFromSpace = [...state.entries].filter(([id]) => !seen.has(id));

  // Fast path: warm sandbox with nothing changed in Space, nothing removed, and no LRU eviction.
  if (
    state.initialized &&
    incoming.length === 0 &&
    removedFromSpace.length === 0 &&
    evictChats.length === 0
  ) {
    return { push: true };
  }

  // Cleared until the plan lands: a plan cut off mid-way must not take the fast path next time,
  // since only the plan script puts its half-done moves back.
  state.initialized = false;
  const plan = await planPull(
    lease,
    {
      fresh,
      removed: removedFromSpace.map(([, entry]) => stamp(entry)),
      tracked: incoming.flatMap(({ id, path, prev }) =>
        prev ? [{ ...stamp(prev), id, to: path }] : [],
      ),
      extracts: incoming.flatMap(({ id, path, prev }) => (prev ? [] : [{ id, path }])),
      evictChats,
    },
    ctx.signal,
  );
  state.initialized = true;
  for (const evictedId of evictChats) chats.delete(evictedId);
  const removedPaths = new Set(plan.removed);
  for (const [id, entry] of removedFromSpace) {
    if (removedPaths.has(entry.path)) state.entries.delete(id);
  }

  // The baseline follows where each file landed, which can differ from its Space path when a
  // move was blocked; the next pull tries again.
  const toPull: (Incoming & { at: string })[] = [];
  for (const candidate of incoming) {
    const { id, prev } = candidate;
    const at = plan.at[id];
    if (!at) {
      // Keep the unsynced local change and its base, so the next push merges against it.
      const base = prev && baseOf(prev);
      if (base) bases.set(id, base);
      continue;
    }
    if (prev) prev.path = at;
    if (candidate.contentChanged) toPull.push({ ...candidate, at });
  }

  interface FetchedFile {
    id: DocumentId;
    /** Absent when the disk already holds these bytes: nothing is rewritten. */
    bytes?: Uint8Array;
    base?: Base;
    entry: ManifestEntry;
    prev?: ManifestEntry;
  }

  // Content is read by document id, so a rename since the tree read can't land on another file.
  async function fetchCandidate(candidate: Incoming & { at: string }): Promise<FetchedFile | null> {
    const { id, ref, at, prev } = candidate;
    const stat = { size: prev?.size ?? 0, mtimeNs: prev?.mtimeNs ?? "0", ino: prev?.ino ?? "0" };
    const updatedAt = ref.updatedAt !== undefined ? { updatedAt: ref.updatedAt } : {};
    if (ref.kind === "tracked") {
      const address = { documentId: id, uri: ref.uri, filePath: ref.uri };
      const grant = await documentGrant(deps, principal, "read", address, "read");
      if (isToolError(grant)) return null;
      const outcome = await readDocument(deps, grant, address, { hostRead: "text" }, ctx);
      if (outcome.isError || outcome.text === undefined) return null;

      const bytes = encoder.encode(outcome.text);
      const hash = sha256(bytes);
      const base: Base = {
        ...(outcome.frontier ? { frontier: outcome.frontier } : {}),
        ...(outcome.showing ? { showing: outcome.showing } : {}),
      };
      return {
        id,
        ...(prev?.kind === "text" && prev.hash === hash ? {} : { bytes }),
        ...(base.frontier || base.showing ? { base } : {}),
        ...(prev ? { prev } : {}),
        entry: {
          path: at,
          kind: "text",
          ...(outcome.frontier ? { baseFrontier: outcome.frontier } : {}),
          ...(outcome.showing ? { showing: outcome.showing } : {}),
          ...updatedAt,
          hash,
          ...stat,
        },
      };
    }

    const { storageUrl } = ref;
    const kept = prev?.kind === "binary" ? prev : undefined;
    const key = objectStoreKeyFromStorageUrl(storageUrl);
    if (!key) return null;
    const stored = await deps.objectStore.get(key);
    if (!stored.ok) return null;
    const hash = sha256(stored.value.bytes);
    return {
      id,
      ...(kept?.hash === hash ? {} : { bytes: stored.value.bytes }),
      ...(prev ? { prev } : {}),
      entry: { path: at, kind: "binary", storageUrl, ...updatedAt, hash, ...stat },
    };
  }

  const pulledDirInos = new Map<string, string>(Object.entries(plan.dirInos));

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
    const written = landedFiles.filter((item) => item.bytes !== undefined);
    const applied =
      written.length > 0
        ? await (async () => {
            const tarEntries = written.map(
              (item): TarEntry => ({ path: item.entry.path, bytes: item.bytes as Uint8Array }),
            );
            // Skip gzip on binary-only batches (MP3/PNG/PDF/EPUB are already compressed).
            const gzip = written.some((item) => item.entry.kind === "text");
            return applyPull(
              lease,
              written.map(({ entry, prev }) => ({
                path: entry.path,
                ...(prev ? { expect: stamp(prev) } : {}),
              })),
              { gzip, bytes: gzip ? await packTarGz(tarEntries) : packTar(tarEntries) },
              ctx.signal,
            );
          })()
        : { placed: {}, dirInos: {} };
    for (const [dir, ino] of Object.entries(applied.dirInos)) pulledDirInos.set(dir, ino);
    for (const item of landedFiles) {
      if (item.bytes !== undefined) {
        const st = applied.placed[item.entry.path];
        // Something changed at the path since the plan: leave it, and the next pull tries again.
        if (!st) {
          const base = item.prev && baseOf(item.prev);
          if (base) bases.set(item.id, base);
          continue;
        }
        [item.entry.size, item.entry.mtimeNs, item.entry.ino] = st;
      }
      if (item.base) bases.set(item.id, item.base);
      state.entries.set(item.id, item.entry);
    }
  }
  updateTrackedDirs(state, pulledDirInos);
  return { push: true };
}

interface Placed {
  /** The node's address when it is live; absent in Trash. */
  uri?: string;
  /** An address that reaches this node by id, in Trash or not. */
  pinned: string;
  /** A stored file's current MIME type. */
  mime?: string;
}

interface FolderPlaced extends Placed {
  id: string;
}

interface FolderLookup {
  path: string;
  /** A tracked document that lived inside this folder, used if the folder moved concurrently in Space. */
  sampleDoc?: { id: string; depthDiff: number };
}

/**
 * Where the tree has each tracked document and each moved/deleted folder now. Read in one pass;
 * null when the tree couldn't be read.
 */
async function readPlaces(
  call: ToolCall,
  ids: readonly string[],
  folders: readonly FolderLookup[],
): Promise<{ places: Map<string, Placed>; folderPlaces: Map<string, FolderPlaced> } | null> {
  const empty = {
    places: new Map<string, Placed>(),
    folderPlaces: new Map<string, FolderPlaced>(),
  };
  const area = spaceArea();
  if (area === undefined || (ids.length === 0 && folders.length === 0)) return empty;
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
      const placeOf = (id: string): Placed | undefined => {
        const nodes = chain(id);
        if (nodes.length === 0 || nodes.some((node) => node.purged)) return undefined;
        const pinned = joinPath(base, ...nodes.map((node) => `${node.name}~${idHex(node.id)}`));
        const live = !nodes.some((node) => node.trashed);
        const mime = nodes.at(-1)?.blob?.mime;
        return {
          pinned,
          ...(live ? { uri: joinPath(base, ...nodes.map((node) => segmentOf(node))) } : {}),
          ...(mime ? { mime } : {}),
        };
      };
      const places = new Map<string, Placed>();
      for (const id of ids) {
        const placed = placeOf(id);
        if (placed) places.set(id, placed);
      }
      const folderPlaces = new Map<string, FolderPlaced>();
      if (folders.length > 0) {
        const childrenByParent = new Map<string, TreeNode[]>();
        for (const node of projection.nodes.values()) {
          if (node.trashed || node.purged) continue;
          const list = childrenByParent.get(node.parent);
          if (list) list.push(node);
          else childrenByParent.set(node.parent, [node]);
        }
        for (const lookup of folders) {
          let curId = scope.root;
          let found: TreeNode | undefined;
          for (const segment of lookup.path.split("/")) {
            found = (childrenByParent.get(curId) ?? []).find(
              (child) => child.kind === "folder" && segmentOf(child) === segment,
            );
            if (!found) break;
            curId = found.id;
          }
          if (!found && lookup.sampleDoc) {
            let cur = projection.nodes.get(lookup.sampleDoc.id);
            for (let step = 0; step < lookup.sampleDoc.depthDiff && cur; step += 1) {
              cur = cur.parent === ROOT ? undefined : projection.nodes.get(cur.parent);
            }
            if (cur && cur.kind === "folder" && !cur.purged) found = cur;
          }
          if (!found) continue;
          const placed = placeOf(found.id);
          if (placed) folderPlaces.set(lookup.path, { ...placed, id: found.id });
        }
      }
      return { places, folderPlaces };
    },
  });
  return read.ok ? read.value : null;
}

interface PendingMove {
  from: string;
  to: string;
  documentId: string;
  afterStat: StatEntry;
}

interface FolderMove {
  from: string;
  to: string;
  ino: string;
}

interface CarriedFile {
  documentId: string;
  to: string;
  stat: StatEntry;
}

/** What one plan item stands for on disk, found again by the path its change reports. */
interface PlanSource {
  /** The disk file or folder the item came from. */
  diskPath?: string;
  documentId?: string;
  /** Tracked files carried by a folder move, updated in the baseline once the folder move lands. */
  carried?: CarriedFile[];
  /** The bytes a write sends, recorded in the baseline once it lands. */
  written?: { kind: "text" | "binary"; stat: StatEntry; hash: string };
  /** The tracked files a delete takes away. */
  deletes?: string[];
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
  const scan = await scanAfterExec(
    lease,
    [...state.entries.values()].map((entry) => entry.path),
    [...state.dirs.keys()],
    signal,
  );

  // Detect folder moves and deletes by directory inode, using the same rule as files.
  const departedDirByIno = new Map<string, string>();
  const missingDirs: string[] = [];
  for (const [prevPath, prevIno] of state.dirs) {
    const curIno = scan.trackedDirs.get(prevPath) ?? null;
    if (curIno === prevIno) continue;
    if (curIno === null) missingDirs.push(prevPath);
    if (prevIno && prevIno !== "0") departedDirByIno.set(prevIno, prevPath);
  }
  const allFolderMoves: FolderMove[] = [];
  const movedDirFroms = new Set<string>();
  for (const [curPath, curIno] of scan.allDirs) {
    if (state.dirs.get(curPath) === curIno) continue;
    const fromPath = departedDirByIno.get(curIno);
    if (!fromPath) continue;
    departedDirByIno.delete(curIno);
    movedDirFroms.add(fromPath);
    allFolderMoves.push({ from: fromPath, to: curPath, ino: curIno });
  }
  const carriedPath = (oldPath: string, excludeFrom?: string): string => {
    let best: FolderMove | undefined;
    for (const fm of allFolderMoves) {
      if (fm.from === excludeFrom) continue;
      if (oldPath.startsWith(`${fm.from}/`) && (!best || fm.from.length > best.from.length)) {
        best = fm;
      }
    }
    return best ? `${best.to}${oldPath.slice(best.from.length)}` : oldPath;
  };
  // Drop subfolder moves already carried to their final spot by an ancestor folder move,
  // and order shallowest destination first so parent folders land before children inside them.
  const effectiveFolderMoves = allFolderMoves
    .filter((fm) => fm.to !== carriedPath(fm.from, fm.from))
    .sort((a, b) => a.to.length - b.to.length || (a.to < b.to ? -1 : 1));
  const rawDeletedDirs = missingDirs
    .filter((dir) => !movedDirFroms.has(dir))
    .sort((a, b) => a.length - b.length);
  const deletedDirs: string[] = [];
  for (const dir of rawDeletedDirs) {
    if (!deletedDirs.some((parent) => dir.startsWith(`${parent}/`))) deletedDirs.push(dir);
  }

  const missing: string[] = [];
  const modified: { path: string; stat: StatEntry; documentId: string }[] = [];

  for (const [documentId, entry] of state.entries) {
    const trackedState = scan.tracked.get(entry.path);
    if (!trackedState || trackedState.status === "missing") {
      missing.push(documentId);
    } else if (trackedState.status === "file") {
      if (
        trackedState.stat.size !== entry.size ||
        trackedState.stat.mtimeNs !== entry.mtimeNs ||
        trackedState.stat.ino !== entry.ino
      ) {
        modified.push({ path: entry.path, stat: trackedState.stat, documentId });
      }
    }
    // status === "other" (e.g. symlink replacing a tracked file): leave tracked entry alone, do not delete.
  }

  // Detect moves by matching inode of a newly created regular file, or a tracked path whose inode
  // changed (a swap `mv a tmp && mv b a && mv tmp b` or overwrite `mv a b`), to a departed tracked
  // file's inode.
  const departedByIno = new Map<string, string[]>();
  const addDeparted = (documentId: string) => {
    const ino = state.entries.get(documentId)?.ino;
    if (!ino || ino === "0") return;
    departedByIno.set(ino, [...(departedByIno.get(ino) ?? []), documentId]);
  };
  for (const documentId of missing) addDeparted(documentId);
  for (const item of modified) {
    if (item.stat.ino !== state.entries.get(item.documentId)?.ino) addDeparted(item.documentId);
  }

  const rawMoves: PendingMove[] = [];
  const movedIds = new Set<string>();
  const created: { path: string; stat: StatEntry }[] = [];
  const displaced: string[] = [];

  for (const item of scan.untracked) {
    const documentId = departedByIno.get(item.stat.ino)?.shift();
    const entry = documentId && state.entries.get(documentId);
    if (documentId && entry) {
      movedIds.add(documentId);
      rawMoves.push({ from: entry.path, to: item.path, documentId, afterStat: item.stat });
      continue;
    }
    created.push(item);
  }

  const edited: { path: string; stat: StatEntry; documentId: string }[] = [];
  for (const item of modified) {
    const ownEntry = state.entries.get(item.documentId);
    if (ownEntry && item.stat.ino !== ownEntry.ino) {
      const arrivedId = departedByIno.get(item.stat.ino)?.shift();
      const arrived = arrivedId && state.entries.get(arrivedId);
      if (arrivedId && arrived) {
        movedIds.add(arrivedId);
        rawMoves.push({
          from: arrived.path,
          to: item.path,
          documentId: arrivedId,
          afterStat: item.stat,
        });
        displaced.push(item.documentId);
        continue;
      }
      if (movedIds.has(item.documentId)) {
        created.push({ path: item.path, stat: item.stat });
        continue;
      }
    }
    edited.push(item);
  }

  // Separate file moves carried by a folder move from independent file moves.
  const carriedByFolder = new Map<string, CarriedFile[]>();
  const ownerFolderMove = (oldPath: string): FolderMove | undefined => {
    let best: FolderMove | undefined;
    for (const fm of effectiveFolderMoves) {
      if (oldPath.startsWith(`${fm.from}/`) && (!best || fm.from.length > best.from.length)) {
        best = fm;
      }
    }
    return best;
  };
  const recordCarried = (owner: FolderMove, file: CarriedFile) => {
    const list = carriedByFolder.get(owner.from);
    if (list) list.push(file);
    else carriedByFolder.set(owner.from, [file]);
  };
  const moves: PendingMove[] = [];
  for (const move of rawMoves) {
    const carried = carriedPath(move.from);
    if (carried !== move.from && move.to === carried) {
      const owner = ownerFolderMove(move.from);
      const entry = state.entries.get(move.documentId);
      if (owner && entry) {
        recordCarried(owner, { documentId: move.documentId, to: move.to, stat: move.afterStat });
        if (move.afterStat.size !== entry.size || move.afterStat.mtimeNs !== entry.mtimeNs) {
          edited.push({ path: move.to, stat: move.afterStat, documentId: move.documentId });
        }
        continue;
      }
    }
    moves.push(move);
  }

  // An in-place edit inside a renamed folder that replaces the file's inode (e.g. `sed -i`)
  // appears as a missing old path + untracked file at the carried path: treat it as an edit.
  if (effectiveFolderMoves.length > 0 && created.length > 0) {
    const createdByPath = new Map(created.map((item, idx) => [item.path, idx]));
    const consumedCreated = new Set<number>();
    for (const documentId of missing) {
      if (movedIds.has(documentId)) continue;
      const entry = state.entries.get(documentId);
      if (!entry) continue;
      const carried = carriedPath(entry.path);
      if (carried === entry.path) continue;
      const idx = createdByPath.get(carried);
      if (idx === undefined) continue;
      const owner = ownerFolderMove(entry.path);
      const item = created[idx];
      if (!owner || !item) continue;
      movedIds.add(documentId);
      consumedCreated.add(idx);
      recordCarried(owner, { documentId, to: item.path, stat: item.stat });
      edited.push({ path: item.path, stat: item.stat, documentId });
    }
    if (consumedCreated.size > 0) {
      const remaining = created.filter((_, idx) => !consumedCreated.has(idx));
      created.length = 0;
      created.push(...remaining);
    }
  }

  const deleted = [...missing, ...displaced].filter((documentId) => !movedIds.has(documentId));
  const pathOf = (documentId: string) => state.entries.get(documentId)?.path as string;

  // Every file whose bytes may have changed: a move's are compared by hash like any edit's.
  const toRead: { path: string; stat: StatEntry; documentId?: string; move?: PendingMove }[] = [
    ...edited,
    ...created,
    ...moves.map((move) => ({
      path: move.to,
      stat: move.afterStat,
      documentId: move.documentId,
      move,
    })),
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  // Deleted files inside a deleted folder are covered by the one folder delete.
  const deletedFileCount = deleted.filter(
    (id) => !deletedDirs.some((dir) => pathOf(id).startsWith(`${dir}/`)),
  ).length;
  // Enforce batch cap before reading/syncing (without touching sync state).
  const totalChangedFiles =
    effectiveFolderMoves.length +
    deletedDirs.length +
    edited.length +
    created.length +
    moves.length +
    deletedFileCount;
  const totalChangedBytes = toRead.reduce((sum, item) => sum + item.stat.size, 0);
  if (totalChangedFiles > MAX_CHANGED_FILES || totalChangedBytes > MAX_BATCH_BYTES) {
    const folder = largestTopLevelFolder(
      toRead.map((item) => ({ path: item.path, size: item.stat.size })),
      deleted.map(pathOf),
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

  const sampleDocForDir = (dir: string): FolderLookup["sampleDoc"] => {
    const prefix = `${dir}/`;
    const dirDepth = dir.split("/").length;
    for (const [id, entry] of state.entries) {
      if (entry.path.startsWith(prefix)) {
        return { id, depthDiff: entry.path.split("/").length - dirDepth };
      }
    }
    return undefined;
  };
  const folderLookups: FolderLookup[] = [
    ...effectiveFolderMoves.map((fm) => ({ path: fm.from, sampleDoc: sampleDocForDir(fm.from) })),
    ...deletedDirs.map((dir) => ({ path: dir, sampleDoc: sampleDocForDir(dir) })),
  ];
  const tree = await readPlaces(
    call,
    [
      ...new Set([
        ...edited.map((item) => item.documentId),
        ...moves.map((move) => move.documentId),
        ...deleted,
      ]),
    ],
    folderLookups,
  );
  // Without the tree, a tracked file would read as new and a deleted one as gone: sync nothing.
  if (!tree)
    return {
      files: [],
      stderrAppend:
        "Skipped syncing: the Space couldn't be read. The sandbox's changes stay on disk and sync after the next command.",
    };
  const { places, folderPlaces } = tree;

  // A plan names Space addresses, which can differ from the disk path the item came from.
  const sources = new Map<string, PlanSource>();
  const source = (planPath: string, add: PlanSource) =>
    sources.set(planPath, { ...sources.get(planPath), ...add });
  const steps: FlowPlan["steps"] = [];
  const textWrites: FlowPlan["writes"] = [];
  /** Tracked files whose bytes equal their baseline: only the stat moves forward. */
  const touched = new Map<string, StatEntry>();
  const preFailed: BashFileChange[] = [];
  const binaryWrites: FlushBinaryWrite[] = [];

  /** Maps pinned move sources to human-readable paths for the receipt. */
  const displayFrom = new Map<string, string>();
  /** Space prefixes already moved by folder moves earlier in this flush. */
  const movedSpacePrefixes: { from: string; to: string }[] = [];

  for (const fm of effectiveFolderMoves) {
    const fPlace = folderPlaces.get(fm.from);
    if (!fPlace) continue;
    const currentFrom =
      fPlace.uri !== undefined
        ? pinLeaf(rebasePath(fPlace.uri, movedSpacePrefixes), fPlace.id)
        : fPlace.pinned;
    // Target has no trailing slash so tree-commands renames/places the folder rather than nesting it
    // inside an existing folder of the target name during a swap.
    steps.push({ op: "mv", from: currentFrom, to: fm.to });
    displayFrom.set(currentFrom, `${fPlace.uri ?? fm.to}/`);
    source(fm.to, {
      diskPath: fm.to,
      carried: carriedByFolder.get(fm.from) ?? [],
    });
    movedSpacePrefixes.push({ from: fPlace.uri ?? fm.from, to: fm.to });
  }

  const queueBinaryWrite = (
    relPath: string,
    bytes: Uint8Array,
    kind: { mimeType: string; fileType: DocumentFileType },
    stat: StatEntry,
    hash: string,
    change: BashFileChange["change"],
    known?: { documentId: string; address: string },
  ) => {
    source(relPath, {
      diskPath: relPath,
      written: { kind: "binary", stat, hash },
      ...(known ? { documentId: known.documentId } : {}),
    });
    binaryWrites.push({
      command: {
        address: known?.address ?? relPath,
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
      // is now. Moving it (to its new path, or back where it was) restores it from Trash.
      const rebasedUri =
        place.uri !== undefined ? rebasePath(place.uri, movedSpacePrefixes) : undefined;
      const mismatch = existing.kind === "text" && textEncodingOf(bytes) !== "utf-8";
      const to = move || rebasedUri === undefined ? relPath : undefined;
      if (to !== undefined && !mismatch) {
        const from = rebasedUri !== undefined ? pinLeaf(rebasedUri, documentId) : place.pinned;
        steps.push({ op: "mv", from, to });
        displayFrom.set(from, place.uri ?? relPath);
        source(to, { diskPath: relPath, documentId });
      }
      if (hash === existing.hash) {
        touched.set(documentId, stat);
        continue;
      }
      if (existing.kind === "binary") {
        // A stored file keeps its type when the new bytes carry no signature (SVG, plain text).
        const mimeType = normalizeMime(
          (await sniffMime(bytes)) ??
            place.mime ??
            storedExtensionMime(splitExtension(relPath).extension) ??
            "application/octet-stream",
        );
        queueBinaryWrite(
          relPath,
          bytes,
          { mimeType, fileType: documentFileTypeFor({ filetype: null, mimeType }) ?? "binary" },
          stat,
          hash,
          change,
          { documentId, address: to ?? (rebasedUri as string) },
        );
        continue;
      }
      if (!mismatch) {
        const path = to ?? (rebasedUri as string);
        const base = baseOf(existing);
        if (base) bases.set(documentId, base);
        source(path, { diskPath: relPath, documentId, written: { kind: "text", stat, hash } });
        textWrites.push({ path, text: utf8.decode(bytes), documentId });
        continue;
      }
      // Binary bytes replace a text or prose document: it goes to Trash, and the bytes arrive as
      // a new file at its name.
      if (rebasedUri !== undefined) {
        steps.push({ op: "rm", path: rebasedUri });
        source(rebasedUri, { deletes: [documentId] });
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
    source(relPath, { diskPath: relPath, written: { kind: "text", stat, hash } });
    textWrites.push({ path: relPath, text: utf8.decode(bytes), documentId: null });
  }

  const deletedIds = new Set(deleted);
  const deletes: string[] = [];
  /** Files deleted on disk whose node is already gone from the Space: nothing to send. */
  const alreadyGone: string[] = [];
  for (const dir of deletedDirs) {
    const ids = [...deletedIds].filter((id) => pathOf(id).startsWith(`${dir}/`));
    for (const id of ids) deletedIds.delete(id);
    const fPlace = folderPlaces.get(dir);
    if (!fPlace?.uri) {
      alreadyGone.push(...ids);
      continue;
    }
    const target = `${rebasePath(fPlace.uri, movedSpacePrefixes)}/`;
    source(target, { deletes: ids });
    deletes.push(target);
  }
  for (const id of deletedIds) {
    const uri = places.get(id)?.uri;
    if (uri === undefined) {
      alreadyGone.push(id);
      continue;
    }
    const target = rebasePath(uri, movedSpacePrefixes);
    source(target, { deletes: [id] });
    deletes.push(target);
  }
  const plan: FlowPlan = { steps, writes: textWrites, deletes };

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
  for (const id of alreadyGone) state.entries.delete(id);
  for (const [id, stat] of touched) {
    const entry = state.entries.get(id);
    if (entry) Object.assign(entry, stat);
  }
  for (const item of landed) {
    if (item.change.failed) continue;
    const from = sources.get(item.sourcePath ?? item.change.path);
    if (!from) continue;
    const { diskPath, documentId, carried, written, deletes: gone } = from;
    if (item.change.change === "moved") {
      if (carried) {
        for (const file of carried) {
          const entry = state.entries.get(file.documentId);
          if (entry) {
            entry.path = file.to;
            Object.assign(entry, file.stat);
          }
        }
      }
      const entry = documentId && state.entries.get(documentId);
      if (entry && diskPath) entry.path = diskPath;
    } else if (item.change.change === "copied") {
      // Flow copied: the shell still removed the source. Dropping its entry lets the next pull restore it.
      if (documentId) state.entries.delete(documentId);
    } else if (item.change.change === "deleted") {
      for (const id of gone ?? []) state.entries.delete(id);
    } else if (item.change.change === "edited" || item.change.change === "created") {
      const id = documentId ?? item.documentId;
      if (!written || !id || !diskPath) continue;
      if (written.kind === "binary") {
        state.entries.set(id, {
          path: diskPath,
          kind: "binary",
          ...(item.storageUrl ? { storageUrl: item.storageUrl } : {}),
          hash: written.hash,
          ...written.stat,
        });
        continue;
      }
      const prev = state.entries.get(id);
      const frontier = item.evidence?.frontier ?? prev?.baseFrontier;
      state.entries.set(id, {
        path: diskPath,
        kind: "text",
        ...(frontier ? { baseFrontier: frontier } : {}),
        ...(prev?.showing ? { showing: prev.showing } : {}),
        hash: written.hash,
        ...written.stat,
      });
    }
  }
  updateTrackedDirs(state, scan.allDirs);

  const evidence = mergedEvidence(landed, bases);
  return {
    files: landed.map(({ change }) => {
      const from = "from" in change && change.from ? displayFrom.get(change.from) : undefined;
      return from ? { ...change, from } : change;
    }),
    ...(evidence ? { evidence } : {}),
  };
}
