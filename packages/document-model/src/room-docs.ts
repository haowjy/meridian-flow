import { decodeImportBlobMeta, type Frontiers, type ImportStatus, LoroDoc } from "loro-crdt";
import {
  type CommitAuthor,
  commitMessage,
  readCommitMessage,
  type TurnAuthor,
} from "./commit-message.js";
import { DiscardedChanges } from "./discarded.js";
import type { Envelope } from "./envelope.js";
import { draftTextPeer, isDraftTextPeer, isServerPeer, type PeerId, peerBeside } from "./peer.js";
import { answerRemovals, removedOnPath } from "./removals.js";
import {
  type BlockId,
  baseTextKey,
  blockOfText,
  configureDoc,
  type DocKey,
  DRAFT_TEXT_MAP,
  type ShapeSchema,
  STRUCTURE_KEY,
  type TextDocKey,
} from "./shape.js";
import { draftTextKeyOf, draftTextOf, removalOf, StructureView } from "./structure.js";
import {
  type DocVersion,
  docCovers,
  docVersion,
  plainVersion,
  type RoomVersion,
  withVector,
} from "./version.js";
import type { DocChange } from "./write.js";

export interface Imported {
  changed: DocKey[];
  pending: boolean;
  restore: DocChange[];
  textRecords?: readonly BlockId[];
}

export interface ImportedBatch extends Imported {
  authors(): ReadonlyMap<BlockId, TurnAuthor>;
}

type Brought = Map<TextDocKey, { doc: LoroDoc; spans: ImportStatus["success"] }>;

function authorsOf(brought: Brought, intoDraft: boolean): ReadonlyMap<BlockId, TurnAuthor> {
  const out = new Map<BlockId, TurnAuthor>();
  for (const [key, { doc, spans }] of brought) {
    let turn: string | null = null;
    let only = true;
    for (const [peer, span] of spans) {
      let counter = span.start;
      while (only && counter < span.end) {
        const change = doc.getChangeAt({ peer, counter });
        const { by, draft } = readCommitMessage(change.message);
        const same = by && "turn" in by && draft === intoDraft && (turn ?? by.turn) === by.turn;
        if (same) turn = by.turn;
        else only = false;
        counter = change.counter + change.length;
      }
    }
    if (only && turn !== null) out.set(blockOfText(key), { turn });
  }
  return out;
}

class RoomDocsFreedError extends Error {
  constructor() {
    super("RoomDocs used after free()");
    this.name = "RoomDocsFreedError";
  }
}

/**
 * Bytes for one doc of a batch or a load that are not a Loro update or snapshot, or fail its
 * checksum (`LORO_ROOM_ERROR.CORRUPT_UPDATE`). Thrown before anything is imported or created.
 */
export class CorruptDocBytesError extends Error {
  constructor(
    readonly key: DocKey,
    reason: string,
  ) {
    super(`doc ${key}: ${reason}`);
    this.name = "CorruptDocBytesError";
  }
}

/**
 * An update for one doc of a batch that depends on history below that doc's shallow cutoff (a tab
 * offline past the cutoff, design §4: `LORO_ROOM_ERROR.HISTORY_CUTOFF`). Thrown before anything
 * is imported or created.
 */
export class HistoryCutoffError extends Error {
  constructor(
    readonly key: DocKey,
    reason: string,
  ) {
    super(`doc ${key}: depends on history below the shallow cutoff (${reason})`);
    this.name = "HistoryCutoffError";
  }
}

type BytesMeta = { startFrontiers: Frontiers; end: DocVersion };

function checkBytes(key: DocKey, bytes: Uint8Array, snapshot: boolean): BytesMeta {
  let meta: ReturnType<typeof decodeImportBlobMeta>;
  try {
    meta = decodeImportBlobMeta(bytes, true);
  } catch (error) {
    throw new CorruptDocBytesError(key, `not Loro bytes, or a failed checksum (${String(error)})`);
  }
  meta.partialStartVersionVector.free();
  const end = plainVersion(meta.partialEndVersionVector);
  if (snapshot && meta.mode !== "snapshot" && meta.mode !== "shallow-snapshot")
    throw new CorruptDocBytesError(key, `a snapshot row holds a Loro ${meta.mode}`);
  return { startFrontiers: meta.startFrontiers, end };
}

/**
 * Throws `HistoryCutoffError` if `doc` would refuse `bytes` for depending on history below its
 * shallow cutoff. The metadata clears every update that starts at or after the cutoff, or brings
 * nothing `doc` lacks. One that starts below it may still land, when its ops below the cutoff are
 * ones `doc` already has and its new ops depend only on ops after it (a tab that rejoined and
 * sends from an old version); the metadata cannot tell that from a stale tab's offline typing, so
 * only that case is settled by importing into a fork.
 */
function checkCutoff(key: DocKey, doc: LoroDoc, bytes: Uint8Array, meta: BytesMeta) {
  if (!doc.isShallow()) return;
  if (docCovers(docVersion(doc), meta.end)) return;
  const since = plainVersion(doc.shallowSinceVV());
  const roots = doc.shallowSinceFrontiers();
  const belowCutoff =
    meta.startFrontiers.length === 0 ||
    meta.startFrontiers.some(
      (id) =>
        id.counter < (since.get(id.peer) ?? 0) &&
        !roots.some((root) => root.peer === id.peer && root.counter === id.counter),
    );
  if (!belowCutoff) return;
  const trial = doc.fork();
  try {
    trial.import(bytes);
  } catch (error) {
    throw new HistoryCutoffError(key, String(error));
  } finally {
    trial.free();
  }
}

/**
 * One copy of a document room's docs (design §1): the structure doc and the text docs this copy
 * owns. A draft's fork (`live` set) owns the structure fork and the text forks of the blocks the
 * draft wrote, and reads every other block's text from Live's copy.
 *
 * Ownership: whoever creates a `RoomDocs` calls `free()` on it, which frees the structure and the
 * owned text docs, never `live`. A `LoroDoc` is WASM memory that no garbage collector reclaims.
 * Any use after `free()` throws `RoomDocsFreedError`.
 */
export class RoomDocs {
  readonly shape: ShapeSchema;
  readonly peer: PeerId;
  private readonly structureDoc: LoroDoc;
  private readonly texts = new Map<TextDocKey, LoroDoc>();
  private readonly textKeysByBlock = new Map<BlockId, Set<TextDocKey>>();
  readonly live: RoomDocs | null;
  private ownedLive: RoomDocs | null = null;
  private discarded?: DiscardedChanges;
  private readonly textWriteListeners = new Set<(key: TextDocKey, doc: LoroDoc) => void>();
  private readonly importListeners = new Set<() => void>();
  private freed = false;

  private constructor(shape: ShapeSchema, peer: PeerId, structure: LoroDoc, live: RoomDocs | null) {
    // A press writes both rooms from one draft copy: two docs of one history written under one
    // peer would mint the same op ids.
    if (live?.peer === peer) throw new Error(`a draft copy and its Live copy share peer ${peer}`);
    this.shape = shape;
    this.peer = peer;
    this.structureDoc = this.adopt(structure);
    this.live = live;
  }

  static create(shape: ShapeSchema, peer: PeerId): RoomDocs {
    return new RoomDocs(shape, peer, new LoroDoc(), null);
  }

  /**
   * A copy loaded from snapshots by doc key (`document_snapshots` rows). Every row is checked before any doc is made, and a load that fails frees what
   * it made. With `live`, a draft's fork: a missing structure row means the fork has no state of
   * its own yet and starts as a fork of Live's.
   */
  static load(
    shape: ShapeSchema,
    peer: PeerId,
    snapshots: Envelope,
    live: RoomDocs | null = null,
  ): RoomDocs {
    for (const [key, bytes] of snapshots) checkBytes(key, bytes, true);
    const bytes = snapshots.get(STRUCTURE_KEY);
    const structure = bytes
      ? LoroDoc.fromSnapshot(bytes)
      : live
        ? live.structure.fork()
        : new LoroDoc();
    const docs = new RoomDocs(shape, peer, structure, live);
    try {
      for (const [key, data] of snapshots)
        if (key !== STRUCTURE_KEY) docs.keepText(key, LoroDoc.fromSnapshot(data));
    } catch (error) {
      docs.free();
      throw error;
    }
    return docs;
  }

  static draftOf(live: RoomDocs, peer: PeerId): RoomDocs {
    return new RoomDocs(live.shape, peer, live.structure.fork(), live);
  }

  get structure(): LoroDoc {
    this.alive();
    return this.structureDoc;
  }

  get draft(): boolean {
    return this.live !== null;
  }

  commit(doc: LoroDoc, options: { by?: CommitAuthor; origin?: string }): void {
    doc.commit({ message: commitMessage(options.by, this.draft), origin: options.origin });
  }

  get isFreed(): boolean {
    return this.freed;
  }

  /**
   * A private copy of these docs under `peer`, for a command or a read to change and drop. A
   * draft's copy comes with its own copy of `live` (so it can be forwarded and pressed without
   * touching the room's); `free()` on the result frees that too. That Live copy takes its own
   * fresh peer in `peer`'s range.
   */
  fork(peer: PeerId): RoomDocs {
    const live = this.live?.fork(peerBeside(peer)) ?? null;
    const copy = new RoomDocs(this.shape, peer, this.structure.fork(), live);
    copy.ownedLive = live;
    for (const [id, doc] of this.texts) copy.keepText(id, doc.fork());
    return copy;
  }

  /**
   * The frontiers of every doc a read of this copy shows: the structure and each block's text doc,
   * Live's where a draft has none of its own. A read that shows a document to the model records
   * these to plan its writes on later (`at`, design §5).
   */
  frontiers(): Map<DocKey, Frontiers> {
    const out = new Map<DocKey, Frontiers>([[STRUCTURE_KEY, this.structure.frontiers()]]);
    for (const [key, doc] of this.shownTexts()) out.set(key, doc.frontiers());
    return out;
  }

  /**
   * A copy of these docs as they read at `frontiers` (from `frontiers()`, possibly with a writer's
   * own commit heads merged in), under `peer`, to plan a write on what its reader saw. Its writes
   * depend on exactly those frontiers, so exported from this copy's version they merge as an
   * offline peer's edit. Each doc is `fork().checkout(frontiers)` with detached editing on, which
   * works on a doc compacted to a shallow snapshot where `forkAt` does not (design §4); the
   * caller checks first that each frontier is in its doc and not below the cutoff, or this
   * throws, having made nothing. A text doc the frontiers do not name did not exist at the read and
   * is left out. In a draft, the copy has its own copy of Live holding Live's texts at their
   * frontiers, with an empty structure: a draft reads its structure from its own fork. Not
   * forwarded; the caller frees it. Export its writes from the `shownVersion()` of the copy it was
   * made from, not the view's own version, which would ship a forked block's whole history.
   */
  at(frontiers: ReadonlyMap<DocKey, Frontiers>, peer: PeerId): RoomDocs {
    const view = (doc: LoroDoc, at: Frontiers) => {
      const copy = doc.fork();
      try {
        copy.checkout(at);
      } catch (error) {
        copy.free();
        throw error;
      }
      copy.setDetachedEditing(true);
      return copy;
    };
    const structure = view(this.structure, frontiers.get(STRUCTURE_KEY) ?? []);
    const live = this.live ? new RoomDocs(this.shape, peerBeside(peer), new LoroDoc(), null) : null;
    const copy = new RoomDocs(this.shape, peer, structure, live);
    copy.ownedLive = live;
    try {
      for (const [key, at] of frontiers) {
        if (key === STRUCTURE_KEY) continue;
        const id = blockOfText(key);
        const doc = this.docAtRead(key, at);
        if (!doc) continue;
        if (copy.textKey(id) === key && this.texts.has(key)) copy.keepText(key, view(doc, at));
        else live?.keepText(key, view(doc, at));
      }
    } catch (error) {
      copy.free();
      throw error;
    }
    return copy;
  }

  textOf(id: BlockId): LoroDoc | undefined {
    this.alive();
    return this.ownTextOf(id) ?? this.live?.textOf(id);
  }

  textKey(id: BlockId): TextDocKey {
    return (this.draft && draftTextKeyOf(this.structure, id)) || baseTextKey(id);
  }

  shownTextKey(id: BlockId): TextDocKey {
    return this.ownTextOf(id) ? this.textKey(id) : baseTextKey(id);
  }

  ownTextOf(id: BlockId): LoroDoc | undefined {
    this.alive();
    return this.texts.get(this.textKey(id));
  }

  *currentTexts(): Iterable<[TextDocKey, LoroDoc]> {
    for (const id of this.textKeysByBlock.keys()) {
      const key = this.textKey(id);
      const doc = this.texts.get(key);
      if (doc) yield [key, doc];
    }
  }

  /** A fork removal with no visible counterpart in Live, even if Live retains its history. */
  isRestorableDraftBlock(id: BlockId): boolean {
    if (!this.live) return false;
    const path = removedOnPath(this, id);
    if (path.length === 0) return false;
    const fork = new StructureView(this);
    return (
      path.some((at) => removalOf(fork.override("order", at))) &&
      !new StructureView(this.live).shown.has(id)
    );
  }

  private *shownTexts(): Iterable<[TextDocKey, LoroDoc]> {
    yield* this.currentTexts();
    for (const [key, doc] of this.live?.texts ?? [])
      if (!this.ownTextOf(blockOfText(key))) yield [key, doc];
  }

  docAtRead(key: DocKey, at: Frontiers): LoroDoc | undefined {
    const own = this.doc(key);
    if (key === STRUCTURE_KEY) return own;
    if (!own) return this.live?.doc(key);
    const have = docVersion(own);
    return at.every(({ peer, counter }) => (have.get(peer) ?? 0) > counter)
      ? own
      : this.live?.doc(key);
  }

  *ownedTexts(): Iterable<[TextDocKey, LoroDoc]> {
    this.alive();
    yield* this.texts;
  }

  writableText(id: BlockId): { key: TextDocKey; doc: LoroDoc; before: Frontiers } {
    const key = this.textKey(id);
    const own = this.texts.get(key);
    let written: { key: TextDocKey; doc: LoroDoc; before: Frontiers };
    if (own) written = { key, doc: own, before: own.frontiers() };
    else {
      const doc = this.textForImport(key);
      written = { key, doc, before: doc.frontiers() };
    }
    for (const listener of this.textWriteListeners) listener(key, written.doc);
    return written;
  }

  /**
   * Calls `listener` with the doc each time a local write is about to go into a text doc (every
   * `writableText`), before its first op: a Loro `UndoManager` records only commits made after it
   * exists, so an Undo history starts watching a doc here. Returns the stop.
   */
  beforeTextWrite(listener: (key: TextDocKey, doc: LoroDoc) => void): () => void {
    this.textWriteListeners.add(listener);
    return () => this.textWriteListeners.delete(listener);
  }

  beforeImport(listener: () => void): () => void {
    this.importListeners.add(listener);
    return () => this.importListeners.delete(listener);
  }

  doc(key: DocKey): LoroDoc | undefined {
    return key === STRUCTURE_KEY ? this.structure : this.texts.get(key);
  }

  *owned(): Iterable<[DocKey, LoroDoc]> {
    yield [STRUCTURE_KEY, this.structure];
    yield* this.texts;
  }

  version(): Map<DocKey, DocVersion> {
    const out = new Map<DocKey, DocVersion>();
    for (const [key, doc] of this.owned()) out.set(key, docVersion(doc));
    return out;
  }

  shownVersion(): Map<DocKey, DocVersion> {
    const out = new Map<DocKey, DocVersion>();
    out.set(STRUCTURE_KEY, docVersion(this.structure));
    for (const [key, doc] of this.shownTexts()) out.set(key, docVersion(doc));
    return out;
  }

  writeVersion(): RoomVersion {
    const out = this.version();
    for (const [key, doc] of this.live?.texts ?? []) {
      const current = this.textKey(blockOfText(key));
      if (!out.has(current)) out.set(current, docVersion(doc));
    }
    return out;
  }

  exportSince(since: RoomVersion = new Map()): Map<DocKey, Uint8Array> {
    const out = new Map<DocKey, Uint8Array>();
    for (const [key, doc] of this.owned()) {
      const from = since.get(key);
      if (!from) out.set(key, doc.export({ mode: "update" }));
      else if (!docCovers(from, docVersion(doc)))
        out.set(
          key,
          withVector(from, (vector) => doc.export({ mode: "update", from: vector })),
        );
    }
    return out;
  }

  snapshots(
    keys: Iterable<DocKey> = [...this.owned()].map(([key]) => key),
  ): Map<DocKey, Uint8Array> {
    const out = new Map<DocKey, Uint8Array>();
    for (const key of keys) {
      const doc = this.doc(key);
      if (doc) out.set(key, doc.export({ mode: "snapshot" }));
    }
    return out;
  }

  /**
   * Import a batch, as one: every entry is checked first, so a batch with an entry that is not
   * Loro bytes (`CorruptDocBytesError`) or depends on history below its doc's shallow cutoff
   * (`HistoryCutoffError`) imports nothing and creates no doc. A doc key this copy has no doc for (a
   * block another copy created or first wrote) gets one: in a draft a fork of Live's doc of that
   * key when Live has one, else empty, so a fork's first write into a block lands rather than
   * staying pending (design §4).
   *
   * Every import into a copy comes here, so every copy answers a removal before anything reads
   * it (design §1, "Removed blocks", rule 1): a removal the batch brought that did not read text
   * this copy holds is restored. Returns the keys that changed, whether any import is pending on
   * ops not yet seen, and the restore this copy wrote, which its holder sends and saves like a
   * local write.
   */
  importBatch(batch: Envelope): ImportedBatch {
    this.alive();
    for (const [key, bytes] of batch) {
      const meta = checkBytes(key, bytes, false);
      const target =
        this.doc(key) ?? (key !== STRUCTURE_KEY ? this.live?.textOf(blockOfText(key)) : undefined);
      if (target) checkCutoff(key, target, bytes, meta);
    }
    for (const listener of this.importListeners) listener();
    const before = this.structureDoc.frontiers();
    const changed: DocKey[] = [];
    const brought: Brought = new Map();
    let pending = false;
    for (const [key, bytes] of batch) {
      const doc = key === STRUCTURE_KEY ? this.structureDoc : this.textForImport(key);
      const at = doc.oplogFrontiers();
      const status = doc.import(bytes);
      if (status.pending) pending = true;
      if (!sameFrontiers(doc.oplogFrontiers(), at)) changed.push(key);
      if (key !== STRUCTURE_KEY && status.success.size > 0)
        brought.set(key, { doc, spans: status.success });
    }
    const textRecords = changed.includes(STRUCTURE_KEY) ? this.changedTextRecords(before) : [];
    for (const id of textRecords) {
      const key = this.textKey(id);
      if (this.forwardText(key) && !changed.includes(key)) changed.push(key);
    }
    const restore = this.reconcileDraftText(textRecords, changed);
    for (const { key } of restore) if (!changed.includes(key)) changed.push(key);
    const typed = restore.flatMap(({ key }) => (key === STRUCTURE_KEY ? [] : [key]));
    if (this.live && isServerPeer(this.peer)) {
      for (const [key, { spans }] of brought) {
        const id = blockOfText(key);
        if (key === this.textKey(id) && [...spans.keys()].some(isDraftTextPeer)) typed.push(key);
      }
    }
    restore.push(...this.answer(before, changed, typed));
    return {
      changed,
      pending,
      restore,
      textRecords,
      authors: () =>
        authorsOf(
          new Map([...brought].filter(([key]) => this.textKey(blockOfText(key)) === key)),
          this.draft,
        ),
    };
  }

  forward(): Imported {
    const live = this.live;
    if (!live) return { changed: [], pending: false, restore: [] };
    for (const listener of this.importListeners) listener();
    const before = this.structureDoc.frontiers();
    const changed: DocKey[] = [];
    if (pullOps(live.structure, this.structure)) changed.push(STRUCTURE_KEY);
    for (const [key] of this.currentTexts()) if (this.forwardText(key)) changed.push(key);
    return { changed, pending: false, restore: this.answer(before, changed) };
  }

  private answer(before: Frontiers, changed: DocKey[], typed: TextDocKey[] = []): DocChange[] {
    if (typed.length === 0 && !changed.includes(STRUCTURE_KEY)) return [];
    const restore = answerRemovals(this, before, { typed, forkOnly: true });
    for (const { key } of restore) if (!changed.includes(key)) changed.push(key);
    return restore;
  }

  free(): void {
    if (this.freed) return;
    this.structureDoc.free();
    for (const doc of this.texts.values()) doc.free();
    this.texts.clear();
    this.textKeysByBlock.clear();
    this.discarded = undefined;
    this.ownedLive?.free();
    this.textWriteListeners.clear();
    this.importListeners.clear();
    this.freed = true;
  }

  private textForImport(key: TextDocKey): LoroDoc {
    const own = this.texts.get(key);
    if (own) return own;
    const base = this.live?.textOf(blockOfText(key));
    return this.keepText(key, base ? base.fork() : new LoroDoc());
  }

  private keepText(key: TextDocKey, doc: LoroDoc): LoroDoc {
    doc.setPeerId(this.draft ? draftTextPeer(this.peer) : this.peer);
    configureDoc(doc, this.shape);
    this.texts.set(key, doc);
    const id = blockOfText(key);
    const keys = this.textKeysByBlock.get(id);
    if (keys) keys.add(key);
    else this.textKeysByBlock.set(id, new Set([key]));
    return doc;
  }

  private changedTextRecords(before: Frontiers): BlockId[] {
    if (!this.draft || sameFrontiers(before, this.structure.frontiers())) return [];
    const diff = this.structure
      .diff(before, this.structure.frontiers(), true)
      .find(([name]) => name === `cid:root-${DRAFT_TEXT_MAP}:Map`)?.[1];
    return diff?.type === "map" ? Object.keys(diff.updated) : [];
  }

  private forwardText(key: TextDocKey): boolean {
    const base = this.live?.textOf(blockOfText(key));
    const into = this.texts.get(key);
    return !!(base && into && pullOps(base, into));
  }

  mergeRetiredTextSince(before: Frontiers): DocChange[] {
    const records = this.changedTextRecords(before);
    for (const id of records) this.forwardText(this.textKey(id));
    return this.mergeRetiredText(records);
  }

  mergeRetiredText(records: Iterable<BlockId> = this.textKeysByBlock.keys()): DocChange[] {
    const before = this.structure.frontiers();
    const merged = this.reconcileDraftText(records, []);
    const typed = merged.flatMap(({ key }) => (key === STRUCTURE_KEY ? [] : [key]));
    return [
      ...merged,
      ...this.answer(
        before,
        merged.map(({ key }) => key),
        typed,
      ),
    ];
  }

  private reconcileDraftText(records: Iterable<BlockId>, written: Iterable<DocKey>): DocChange[] {
    const live = this.live;
    if (!live || !isServerPeer(this.peer)) return [];
    const candidates = new Set<TextDocKey>();
    for (const id of records)
      for (const key of this.textKeysByBlock.get(id) ?? []) candidates.add(key);
    for (const key of written) if (key !== STRUCTURE_KEY) candidates.add(key);
    const merged: (DocChange & { key: TextDocKey })[] = [];
    for (const key of candidates) {
      const id = blockOfText(key);
      const current = this.textKey(id);
      if (current === key) continue;
      const record = draftTextOf(this.structure, id);
      const old = this.texts.get(key);
      if (!old) continue;
      const own = this.texts.get(current);
      const base = live.textOf(id);
      const liveVersion = base && docVersion(base);
      const ownVersion = own && docVersion(own);
      if (
        ![...docVersion(old)].some(
          ([peer, end]) =>
            isDraftTextPeer(peer) &&
            end >
              Math.max(
                record?.seen.get(peer) ?? 0,
                liveVersion?.get(peer) ?? 0,
                ownVersion?.get(peer) ?? 0,
              ),
        )
      )
        continue;
      const change = this.mergeText(key);
      if (change) merged.push(change);
    }
    this.discarded ??= new DiscardedChanges();
    return [
      ...merged,
      ...this.discarded.reopen(this, [...candidates, ...merged.map(({ key }) => key)], (key) =>
        this.mergeText(key),
      ),
    ];
  }

  private mergeText(key: TextDocKey): (DocChange & { key: TextDocKey }) | undefined {
    const current = this.textKey(blockOfText(key));
    const old = this.texts.get(key);
    if (!old || current === key) return undefined;
    const doc = this.textForImport(current);
    const before = doc.frontiers();
    return pullOps(old, doc) ? { key: current, doc, before, after: doc.frontiers() } : undefined;
  }

  private alive() {
    if (this.freed) throw new RoomDocsFreedError();
  }

  private adopt(doc: LoroDoc): LoroDoc {
    doc.setPeerId(this.peer);
    return configureDoc(doc, this.shape);
  }
}

function pullOps(from: LoroDoc, into: LoroDoc): boolean {
  const at = into.oplogFrontiers();
  const update = withVector(docVersion(into), (version) =>
    from.export({ mode: "update", from: version }),
  );
  into.import(update);
  return !sameFrontiers(into.oplogFrontiers(), at);
}

function sameFrontiers(a: Frontiers, b: Frontiers): boolean {
  return (
    a.length === b.length &&
    a.every((id) => b.some((other) => other.peer === id.peer && other.counter === id.counter))
  );
}
