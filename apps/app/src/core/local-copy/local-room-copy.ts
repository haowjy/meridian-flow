import type { DocKey, DocVersion, RoomVersion } from "@meridian/document-model";
import { encodeEnvelope } from "@meridian/document-model/envelope";
import type { TransportedCopy } from "../transport/loro-room-transport";
import { type CopyOwner, type LoadedCopy, LocalCopyStore } from "./local-copy-store";

const COMPACT_EVERY = 200;

/** What a room's copy stores and sends: `RoomDocs` is one, a list's single document is another. */
export type CopiedDocs = {
  readonly isFreed: boolean;
  version(): Map<DocKey, DocVersion>;
  exportSince(since: RoomVersion): Map<DocKey, Uint8Array>;
  snapshots(): Map<DocKey, Uint8Array>;
};

type TabMessage = { batch: Uint8Array; scope: string | null };

export type LocalRoomCopyOptions = {
  docs: CopiedDocs;
  /** The stored copy's name; without one the room has no copy and no other-tabs channel. */
  name: string | null;
  /** Whether the copy may be stored at all; read once, when the copy loads. */
  persist: Promise<boolean> | boolean;
  /** A batch another tab of this browser wrote to the same copy. */
  onTabBatch: (batch: Uint8Array) => void;
  /** Tabs with different scopes share a name but not batches. */
  scope?: () => string | null;
  /** Whose data this tab holds, when a copy can be replaced by another owner's: appends and `replace` check it in the store's own transaction. */
  owner?: () => CopyOwner | null;
};

/**
 * One room's stored copy and its other-tabs channel, shared by every kind of room: the store's
 * open and read, its append and compaction, the `BroadcastChannel`, and the transport's `copy`
 * port. The session owns what to do with a batch it imports.
 */
export class LocalRoomCopy {
  private store: LocalCopyStore | null = null;
  private tabs: BroadcastChannel | null = null;
  private appended = 0;
  private released = false;

  constructor(private readonly options: LocalRoomCopyOptions) {}

  get isStored(): boolean {
    return this.store !== null;
  }

  /**
   * Reads the stored copy and hands it to `accept` (which imports it); then keeps the store for
   * writes. Nothing is kept once `release` or `close` ran, or when the copy could not be read.
   */
  async load(accept: (loaded: LoadedCopy) => void): Promise<void> {
    if (
      !this.options.name ||
      typeof indexedDB === "undefined" ||
      !(await this.options.persist) ||
      this.released
    )
      return;
    let opening: LocalCopyStore | null = null;
    try {
      const store = await LocalCopyStore.open(indexedDB, this.options.name);
      opening = store;
      store.db.onversionchange = () => {
        if (this.store === store) this.store = null;
        void store.close();
      };
      if (this.released) return;
      const loaded = await store.read();
      if (this.released || store.isClosed) return;
      accept(loaded);
      this.store = store;
      if (loaded.updates.length > 0) this.compact();
    } catch (error) {
      reportError(error);
    } finally {
      if (opening !== this.store) await opening?.close();
    }
  }

  append(batch: Uint8Array): void {
    const store = this.store;
    if (!store) return;
    void store.append(batch, this.options.owner?.() ?? undefined).catch(noop);
    if (++this.appended >= COMPACT_EVERY) this.compact();
  }

  /** Replaces the stored log with the docs' snapshots. */
  compact(): void {
    const store = this.store;
    if (!store || this.options.docs.isFreed) return;
    this.appended = 0;
    void store.compact(this.options.docs.snapshots()).catch(noop);
  }

  /** Swaps the stored copy for the docs' snapshots and the current owner in one write: the copy's identity changes with its data. */
  replace(): void {
    const store = this.store;
    const owner = this.options.owner?.();
    if (!store || !owner || this.options.docs.isFreed) return;
    this.appended = 0;
    void store.replace(this.options.docs.snapshots(), owner).catch(noop);
  }

  markSaved(version: RoomVersion): void {
    void this.store?.markSaved(version).catch(noop);
  }

  putMeta(key: string, value: unknown): void {
    void this.store?.putMeta(key, value).catch(noop);
  }

  readMeta(key: string): Promise<unknown> {
    return this.store?.readMeta(key) ?? Promise.resolve(undefined);
  }

  startTabs(): void {
    const name = this.options.name;
    if (this.tabs || this.released || !name || typeof BroadcastChannel !== "function") return;
    const tabs = new BroadcastChannel(`meridian:copy:${name}`);
    tabs.onmessage = ({ data }: MessageEvent<TabMessage>) => {
      if (!(data?.batch instanceof Uint8Array)) return;
      if (data.scope !== undefined && data.scope !== (this.options.scope?.() ?? null)) return;
      this.options.onTabBatch(data.batch);
    };
    this.tabs = tabs;
  }

  stopTabs(): void {
    this.tabs?.close();
    this.tabs = null;
  }

  postToTabs(batch: Uint8Array): void {
    this.tabs?.postMessage({ batch, scope: this.options.scope?.() ?? null } satisfies TabMessage);
  }

  /** The transport's view of the copy; the session supplies how a server batch is imported. */
  transportPort(importRemote: TransportedCopy["importRemote"]): TransportedCopy {
    const { docs } = this.options;
    return {
      version: () => docs.version(),
      exportSince: (since) => {
        const entries = docs.exportSince(since);
        return entries.size > 0 ? encodeEnvelope(entries) : null;
      },
      importRemote,
    };
  }

  /** Stops the channel and lets go of the store without writing: for a copy about to be deleted. */
  release(): Promise<void> {
    this.released = true;
    this.stopTabs();
    const store = this.store;
    this.store = null;
    return store?.close() ?? Promise.resolve();
  }

  /** As `release`, after a last compaction if anything was appended since the last one. */
  async close(): Promise<void> {
    const store = this.store;
    const compacted =
      store && !this.options.docs.isFreed && this.appended > 0
        ? store.compact(this.options.docs.snapshots()).catch(noop)
        : null;
    await Promise.all([compacted, this.release()]);
  }
}

function noop() {}
