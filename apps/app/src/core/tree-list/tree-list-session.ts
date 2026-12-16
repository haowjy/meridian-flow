import { decodeLoroJoinExtra, loroRoomName, type TreeListRef } from "@meridian/contracts/protocol";
import { LIVE, replayView, type TreeProjection, type View } from "@meridian/project-tree";
import type { LoroDoc } from "loro-crdt";
import { treeListCopyPrefix } from "../local-copy/copy-names";
import { type CopiedDocs, LocalRoomCopy } from "../local-copy/local-room-copy";
import type { CollabRuntime } from "../transport/collab-runtime";
import type { LoroRoomTransport, RoomTransportState } from "../transport/loro-room-transport";
import { type RoomSyncStatus, syncStatusOf } from "../transport/sync-status";

export type TreeListSnapshot = {
  /** A copy of another list is replaced by a new document: read it from the snapshot each time. */
  readonly doc: LoroDoc;
  readonly version: number;
  readonly status: RoomSyncStatus;
  readonly readOnly?: boolean;
};

const LIST_META = "list";

function freshDoc(rt: CollabRuntime): LoroDoc {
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
  readonly loaded: Promise<void>;

  constructor(
    private readonly runtime: CollabRuntime,
    readonly accountId: string,
    readonly list: TreeListRef,
    signedIn: () => boolean,
    private readonly accountChanged: () => void,
    private readonly onLocalWrite: () => void,
  ) {
    const doc = freshDoc(runtime);
    this.current = { doc, version: 0, status: "waiting" };
    this.watch(doc);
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
    const rt = this.runtime;
    return {
      get isFreed() {
        return session.isClosed;
      },
      version: () => new Map([[rt.STRUCTURE_KEY, rt.docVersion(this.current.doc)]]),
      exportSince: (since) => {
        const doc = this.current.doc;
        const from = since.get(rt.STRUCTURE_KEY) ?? new Map();
        if (rt.docCovers(from, rt.docVersion(doc))) return new Map();
        const update = rt.withVector(from, (vector) =>
          doc.export({ mode: "update", from: vector }),
        );
        return new Map([[rt.STRUCTURE_KEY, update]]);
      },
      snapshots: () => new Map([[rt.STRUCTURE_KEY, this.current.doc.export({ mode: "snapshot" })]]),
    };
  }

  private async load(): Promise<void> {
    const rt = this.runtime;
    const listKey = rt.STRUCTURE_KEY;
    await this.copy.load((loaded) => {
      const snapshot = loaded.snapshots.get(listKey);
      const batches = [
        snapshot,
        ...loaded.updates.map((batch) => rt.decodeEnvelope(batch).get(listKey)),
      ].filter((bytes): bytes is Uint8Array => bytes !== undefined);
      if (batches.length > 0) this.current.doc.importBatch(batches);
      const listId = loaded.meta.get(LIST_META);
      this.listId = typeof listId === "string" ? listId : null;
    });
    if (this.isClosed) return;
    this.copy.startTabs();
    this.connect();
  }

  private watch(doc: LoroDoc) {
    const rt = this.runtime;
    this.stopLocal?.();
    this.stopLocal = doc.subscribeLocalUpdates((bytes) => {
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
    const bytes = rt.decodeEnvelope(batch).get(rt.STRUCTURE_KEY);
    if (!bytes) return;
    this.current.doc.import(bytes);
    if (store) this.copy.append(batch);
  }

  private onJoined = (extra: Uint8Array | undefined): "rejoin" | undefined => {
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
    const doc = freshDoc(this.runtime);
    this.watch(doc);
    // A render may still hold the old copy's snapshot: it is freed with the session.
    this.retired.push(this.current.doc);
    this.publish({ doc, version: this.current.version + 1 });
    this.copy.replace();
    return "rejoin";
  };

  private connect() {
    const transport = this.runtime.createLoroRoomTransport({
      room: { kind: "tree", list: this.list },
      peer: this.current.doc.peerIdStr,
      account: this.accountId,
      onAccountChanged: this.accountChanged,
      copy: this.copy.transportPort((batch) => this.importBatch(batch, true)),
      onJoined: this.onJoined,
    });
    this.transport = transport;
    let latestState: RoomTransportState | null = null;
    const publishState = (next: RoomTransportState) =>
      this.publish({
        status: syncStatusOf(next.status, transport.synced),
        ...(next.access !== null ? { readOnly: next.access === "read" } : {}),
      });
    transport.subscribeState((next) => {
      latestState = next;
      publishState(next);
    });
    void transport.whenSynced.then(() => {
      if (latestState) publishState(latestState);
    });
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
    this.current.doc.free();
  }
}
