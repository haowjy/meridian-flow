import {
  type BlockId,
  blockOfText,
  type DocChange,
  type DocKey,
  decodeEnvelope,
  type Envelope,
  type RoomDocs,
  STRUCTURE_KEY,
  type TurnAuthor,
} from "@meridian/document-model";
import type { EditorView } from "prosemirror-view";

export type RemoteAuthors = ReadonlyMap<BlockId, TurnAuthor>;

const EMPTY_AUTHORS: RemoteAuthors = new Map();

export interface EditorListener {
  before(): void;
  after(changed: ReadonlySet<DocKey>, remote: RemoteAuthors | null): void;
}

export type PublishWrite = (changes: DocChange[]) => void;

interface Room {
  views: Set<EditorView>;
  queued: { docs: RoomDocs; batch: Envelope; publish: PublishWrite; landing: boolean }[];
  releasing: boolean;
  drafts: Map<RoomDocs, PublishWrite>;
  listeners: Map<RoomDocs, Set<EditorListener>>;
}

const rooms = new WeakMap<RoomDocs, Room>();

function roomOf(docs: RoomDocs): Room {
  const root = docs.live ?? docs;
  let room = rooms.get(root);
  if (!room) {
    room = {
      views: new Set(),
      queued: [],
      releasing: false,
      drafts: new Map(),
      listeners: new Map(),
    };
    rooms.set(root, room);
  }
  return room;
}

export function importRemoteUpdate(
  docs: RoomDocs,
  bytes: Uint8Array,
  publish: PublishWrite,
  landing: boolean,
): { changed: DocKey[]; pending: boolean } | null {
  const batch = decodeEnvelope(bytes);
  const room = roomOf(docs);
  if (room.queued.length > 0 || composing(room)) {
    room.queued.push({ docs, batch, publish, landing });
    return null;
  }
  return apply(room, docs, batch, publish, landing);
}

export function heldUpdateCount(docs: RoomDocs): number {
  return rooms.get(docs.live ?? docs)?.queued.length ?? 0;
}

export function prepareLocalChange(docs: RoomDocs): (changed: Iterable<DocKey>) => void {
  const room = roomOf(docs);
  capture(room, docs);
  return (changed) => {
    const keys = new Set(changed);
    if (keys.size > 0) deliver(room, docs, keys, null);
  };
}

function apply(
  room: Room,
  docs: RoomDocs,
  batch: Envelope,
  publish: PublishWrite,
  landing: boolean,
) {
  for (const draft of room.drafts.keys()) if (draft.isFreed) room.drafts.delete(draft);
  const targets = docs.live ? [docs] : [docs, ...room.drafts.keys()];
  for (const target of targets) capture(room, target);
  const result = docs.importBatch(batch);
  if (result.restore.length) publish(result.restore);
  const changed = new Set(result.changed);
  for (const id of result.textRecords ?? []) changed.add(docs.shownTextKey(id));
  const authors = landing ? result.authors() : EMPTY_AUTHORS;
  deliver(room, docs, changed, authors);
  if (!docs.live) forwardInto(room, changed, authors);
  return { changed: result.changed, pending: result.pending };
}

function forwardInto(room: Room, changed: ReadonlySet<DocKey>, authors: RemoteAuthors) {
  for (const [draft, publishDraft] of room.drafts) {
    const forwarded = draft.forward();
    if (forwarded.restore.length) publishDraft(forwarded.restore);
    const keys = new Set([
      ...forwarded.changed,
      ...[...changed].filter((key) => key === STRUCTURE_KEY || !draft.ownTextOf(blockOfText(key))),
    ]);
    deliver(room, draft, keys, authors);
  }
}

export function forwardLocalWrite(live: RoomDocs, changed: Iterable<DocKey>) {
  const room = rooms.get(live);
  if (!room || live.live) return;
  for (const draft of room.drafts.keys()) if (draft.isFreed) room.drafts.delete(draft);
  if (room.drafts.size === 0) return;
  for (const draft of room.drafts.keys()) capture(room, draft);
  forwardInto(room, new Set(changed), EMPTY_AUTHORS);
}

export function registerDraft(draft: RoomDocs, publish: PublishWrite): () => void {
  if (!draft.live) throw new Error("registerDraft takes a draft's fork");
  const room = roomOf(draft);
  room.drafts.set(draft, publish);
  return () => {
    if (room.drafts.get(draft) === publish) room.drafts.delete(draft);
  };
}

function capture(room: Room, docs: RoomDocs): void {
  for (const listener of room.listeners.get(docs) ?? []) listener.before();
}

function deliver(
  room: Room,
  docs: RoomDocs,
  changed: ReadonlySet<DocKey>,
  remote: RemoteAuthors | null,
) {
  for (const listener of room.listeners.get(docs) ?? []) listener.after(changed, remote);
}

function composing(room: Room): boolean {
  for (const view of room.views) if (!view.isDestroyed && view.composing) return true;
  return false;
}

export function listenToImports(docs: RoomDocs, listener: EditorListener): () => void {
  const room = roomOf(docs);
  let set = room.listeners.get(docs);
  if (!set) {
    set = new Set();
    room.listeners.set(docs, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) room.listeners.delete(docs);
  };
}

/**
 * Bind `view` to the room's hold. The release waits for ProseMirror to read the composition's last
 * DOM change into its state: it runs from a timer after `compositionend`, and again from every
 * view update, and only when no view on the room is composing. `destroy` releases what the room
 * still holds into docs that are alive, and drops a batch held for docs already freed.
 */
export function attachCompositionHold(docs: RoomDocs, view: EditorView) {
  const room = roomOf(docs);
  room.views.add(view);
  const schedule = () => {
    if (room.queued.length === 0 || room.releasing) return;
    room.releasing = true;
    setTimeout(() => {
      room.releasing = false;
      release(room);
    }, 0);
  };
  view.dom.addEventListener("compositionend", schedule);
  return {
    update: () => {
      if (!view.composing) schedule();
    },
    destroy: () => {
      view.dom.removeEventListener("compositionend", schedule);
      room.views.delete(view);
      release(room);
    },
  };
}

function release(room: Room) {
  while (room.queued.length > 0 && !composing(room)) {
    const next = room.queued.shift();
    if (next && !next.docs.isFreed) apply(room, next.docs, next.batch, next.publish, next.landing);
  }
}
