import { decodeLoroJoinExtra, loroRoomName, type TreeListRef } from "@meridian/contracts/protocol";
import { LIVE, replay, replayView, type TreeProjection, type View } from "@meridian/project-tree";
import type { LoroDoc } from "loro-crdt";
import { treeListCopyPrefix } from "../local-copy/copy-names";
import { type CopiedDocs, LocalRoomCopy } from "../local-copy/local-room-copy";
import type { LoroRoomTransport, RoomConnectionState } from "../transport/loro-room-transport";
import { type RoomSyncStatus, syncStatusOf } from "../transport/sync-status";
import type { TreeListRuntime } from "./tree-list-runtime";

export type TreeListSnapshot = {
  /** The copy, or null while the Loro runtime loads. A copy of another list is replaced by a new document: read it from the snapshot each time. */
  readonly doc: LoroDoc | null;
  readonly version: number;
  readonly status: RoomSyncStatus;
  readonly readOnly?: boolean;
};

const LIST_META = "list";
const EMPTY_PROJECTION: TreeProjection = replay([]);

let cachedTreeRuntime: TreeListRuntime | null = null;
let treeRuntimePromise: Promise<TreeListRuntime> | null = null;

function loadTreeListRuntime(): Promise<TreeListRuntime> {
  if (cachedTreeRuntime) return Promise.resolve(cachedTreeRuntime);
  treeRuntimePromise ??= import("./tree-list-runtime").then(
    (m) => {
      cachedTreeRuntime = m.treeListRuntime;
      return m.treeListRuntime;
    },
    (error) => {
      treeRuntimePromise = null;
      throw error;
    },
  );
  return treeRuntimePromise;
}

function freshDoc(rt: TreeListRuntime): LoroDoc {
  const doc = new rt.LoroDoc();
  doc.setPeerId(BigInt(rt.freshPeerId()));
  return doc;
}

export class TreeListSession {
  private current: TreeListSnapshot;
  private readonly listeners = new Set<() => void>();
  private isClosed = false;
  private readonly copy: LocalRoomCopy;
  private listId: string | null = null;

  get id(): string | null {
    return this.listId;
  }
  private transport: LoroRoomTransport | null = null;
  private stopLocal: (() => void) | null = null;
  /** Counts changes to any copy as they land: `version` publishes a microtask later, and a record appended in this one must be in the next replay. */
  private edits = 0;
  private changed = false;
  private readonly retired: LoroDoc[] = [];
  private runtime: TreeListRuntime | null = cachedTreeRuntime;
  readonly loaded: Promise<void>;

  constructor(
    readonly accountId: string,
    readonly list: TreeListRef,
    signedIn: () => boolean,
    private readonly accountChanged: () => void,
    private readonly onLocalWrite: () => void,
  ) {
    const doc = this.runtime ? freshDoc(this.runtime) : null;
    this.current = { doc, version: 0, status: "waiting" };
    if (doc) this.watch(doc);
    this.copy = new LocalRoomCopy({
      docs: this.listDocs(),
      name: `${treeListCopyPrefix(accountId)}${loroRoomName({ kind: "tree", list })}`,
      persist: signedIn(),
      scope: () => this.listId,
      owner: () => (this.listId === null ? null : { key: LIST_META, value: this.listId }),
      onTabBatch: (batch) => this.importBatch(batch, false),
    });
    this.loaded = this.load();
  }

  private listDocs(): CopiedDocs {
    const session = this;
    return {
      get isFreed() {
        return session.isClosed;
      },
      version: () => {
        const rt = this.runtime;
        const doc = this.current.doc;
        if (!rt || !doc) return new Map();
        return new Map([[rt.STRUCTURE_KEY, rt.docVersion(doc)]]);
      },
      exportSince: (since) => {
        const rt = this.runtime;
        const doc = this.current.doc;
        if (!rt || !doc) return new Map();
        const from = since.get(rt.STRUCTURE_KEY) ?? new Map();
        if (rt.docCovers(from, rt.docVersion(doc))) return new Map();
        const update = rt.withVector(from, (vector) =>
          doc.export({ mode: "update", from: vector }),
        );
        return new Map([[rt.STRUCTURE_KEY, update]]);
      },
      snapshots: () => {
        const rt = this.runtime;
        const doc = this.current.doc;
        if (!rt || !doc) return new Map();
        return new Map([[rt.STRUCTURE_KEY, doc.export({ mode: "snapshot" })]]);
      },
    };
  }

  private async load(): Promise<void> {
    if (!this.runtime) this.runtime = await loadTreeListRuntime();
    const rt = this.runtime;
    if (this.isClosed) return;
    if (!this.current.doc) {
      const doc = freshDoc(rt);
      this.watch(doc);
      this.current = { ...this.current, doc };
    }
    const listKey = rt.STRUCTURE_KEY;
    await this.copy.load((loaded) => {
      const snapshot = loaded.snapshots.get(listKey);
      const batches = [
        snapshot,
        ...loaded.updates.map((batch) => rt.decodeEnvelope(batch).get(listKey)),
      ].filter((bytes): bytes is Uint8Array => bytes !== undefined);
      if (batches.length > 0) this.current.doc?.importBatch(batches);
      const listId = loaded.meta.get(LIST_META);
      this.listId = typeof listId === "string" ? listId : null;
    });
    if (this.isClosed) return;
    this.copy.startTabs();
    this.connect(rt);
  }

  private watch(doc: LoroDoc) {
    this.stopLocal?.();
    this.stopLocal = doc.subscribeLocalUpdates((bytes) => {
      const rt = this.runtime;
      if (!rt) return;
      const batch = rt.encodeEnvelope(new Map([[rt.STRUCTURE_KEY, bytes]]));
      this.copy.append(batch);
      this.copy.postToTabs(batch);
      this.transport?.send(batch);
      this.onLocalWrite();
    });
    doc.subscribe(() => this.noteChange(doc));
  }

  private noteChange(doc: LoroDoc) {
    if (doc !== this.current.doc) return;
    this.edits += 1;
    if (this.changed) return;
    this.changed = true;
    queueMicrotask(() => {
      this.changed = false;
      this.publish({ version: this.current.version + 1 });
    });
  }

  private importBatch(batch: Uint8Array, store: boolean) {
    const rt = this.runtime;
    const doc = this.current.doc;
    if (!rt || !doc) return;
    const bytes = rt.decodeEnvelope(batch).get(rt.STRUCTURE_KEY);
    if (!bytes) return;
    doc.import(bytes);
    if (store) this.copy.append(batch);
  }

  private onJoined = (extra: Uint8Array | undefined): "rejoin" | undefined => {
    const rt = this.runtime;
    if (!rt) return undefined;
    const named = decodeLoroJoinExtra(extra).list ?? null;
    if (named === null || named === this.listId) return undefined;
    // A copy never joined holds only what this browser wrote to this list before its first Join,
    // such as a file made while the project's create was still on its way: it is this list's.
    const unjoined = this.listId === null;
    this.listId = named;
    if (unjoined) {
      this.copy.putMeta(LIST_META, named);
      return undefined;
    }
    const doc = freshDoc(rt);
    this.watch(doc);
    // A render may still hold the old copy's snapshot: it is freed with the session.
    if (this.current.doc) this.retired.push(this.current.doc);
    this.publish({ doc, version: this.current.version + 1 });
    this.copy.replace();
    return "rejoin";
  };

  private connect(rt: TreeListRuntime) {
    const doc = this.current.doc;
    if (!doc) return;
    const transport = rt.createLoroRoomTransport({
      room: { kind: "tree", list: this.list },
      peer: doc.peerIdStr,
      account: this.accountId,
      onAccountChanged: this.accountChanged,
      copy: this.copy.transportPort((batch) => this.importBatch(batch, true)),
      onJoined: this.onJoined,
    });
    this.transport = transport;
    let state: RoomConnectionState = { kind: "connecting", attempt: 1 };
    const publishStatus = () => this.publish({ status: syncStatusOf(state, transport.synced) });
    transport.subscribeAccess((access) => {
      if (access === "read" || access === "edit") this.publish({ readOnly: access === "read" });
    });
    transport.subscribeStatus((next) => {
      state = next;
      publishStatus();
    });
    void transport.whenSynced.then(publishStatus);
  }

  private publish(change: Partial<TreeListSnapshot>) {
    if (this.isClosed) return;
    const next = { ...this.current, ...change };
    if (
      next.doc === this.current.doc &&
      next.version === this.current.version &&
      next.status === this.current.status &&
      next.readOnly === this.current.readOnly
    )
      return;
    this.current = next;
    for (const listener of this.listeners) listener();
  }

  async whenSaved(signal: AbortSignal): Promise<boolean> {
    await this.loaded;
    return this.transport?.whenSentAcknowledged(signal, this.listDocs().version()) ?? false;
  }

  getSnapshot = (): TreeListSnapshot => this.current;

  private readonly replayed = new Map<
    string | null,
    { doc: LoroDoc; edits: number; projection: TreeProjection }
  >();

  replay(view: View = LIVE): TreeProjection {
    const { doc } = this.current;
    if (!doc) return EMPTY_PROJECTION;
    const held = this.replayed.get(view.draft);
    if (held?.doc === doc && held.edits === this.edits) return held.projection;
    const projection = replayView(doc, view);
    this.replayed.set(view.draft, { doc, edits: this.edits, projection });
    return projection;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  close() {
    if (this.isClosed) return;
    void this.copy.close();
    this.isClosed = true;
    this.listeners.clear();
    this.transport?.destroy();
    this.stopLocal?.();
    this.replayed.clear();
    for (const doc of this.retired) doc.free();
    this.current.doc?.free();
  }
}
