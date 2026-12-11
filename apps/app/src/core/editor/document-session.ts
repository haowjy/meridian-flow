import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import {
  LORO_JOIN_ERROR,
  LORO_ROOM_ERROR,
  loroRoomName,
  ROOM_SAVE_MAX_WAIT_MS,
} from "@meridian/contracts/protocol";
import {
  batchEnd,
  type DocChange,
  type DocKey,
  type DocVersion,
  decodeRoomVersion,
  docCovers,
  encodeChanges,
  encodeEnvelope,
  freshPeerId,
  mergeVersion,
  RoomDocs,
  type RoomVersion,
  STRUCTURE_KEY,
  versionCovers,
} from "@meridian/document-model";
import {
  forwardLocalWrite,
  importRemoteUpdate,
  prepareLocalChange,
  registerDraft,
  UNTRACKED_ORIGIN,
  writeCodeBlock,
  writeProseMirror,
} from "@meridian/loro-prosemirror";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { requireReload } from "@/client/release/release";
import type {
  LoroRoomTransport,
  PresenceTransport,
  ResetDisposition,
  RoomAccess,
  RoomConnectionState,
  ServerBatch,
  TransportedCopy,
} from "@/core/transport/loro-room-transport";
import { syncStatusOf } from "@/core/transport/sync-status";
import { INITIALIZED_META, SAVED_META } from "../local-copy/local-copy-store";
import { LocalRoomCopy } from "../local-copy/local-room-copy";
import { DocumentHistory } from "./editor-history";
import {
  createLocalPresence,
  type LocalPresence,
  type LocalPresenceFields,
} from "./local-presence";
import { documentShape } from "./room-content";
import type { SchemaFence } from "./schema-fence";
import { wordsBeyond } from "./unsent-words";

export type { SchemaFence } from "./schema-fence";

const LOCAL_PERSISTENCE_TRANSPORT_TIMEOUT_MS = 1_000;
const TAB_QUIET_MS = 4_000;
// Server debounce cap plus an equal margin so slow 14k–20k-block snapshot writes don't flash a false error.
const SAVE_OVERDUE_MS = ROOM_SAVE_MAX_WAIT_MS * 2;

export type DocumentSessionStatus =
  | "detached"
  | "syncing"
  | "synced"
  | "offline"
  | "access-lost"
  | "destroyed";

export type DocumentSessionSnapshot = {
  documentId: string;
  roomKey: string;
  room: DocumentRoom;
  status: DocumentSessionStatus;
  serverHasLocalChanges: boolean;
  saveFailed: boolean;
  connectionState: RoomConnectionState | null;
  access: RoomAccess | null;
  readOnlyWhy?: ClosedOwnerWhy;
  schemaFence: SchemaFence | null;
  copyDiscarded: boolean;
  holdsUndeliverableEdits: boolean;
};

export function historyCutOff(state: RoomConnectionState | null | undefined): boolean {
  return state?.kind === "terminal" && state.reason === "history-cutoff";
}

export type DocumentSessionTransportFactory = (opts: {
  room: DocumentRoom;
  peer: string;
  copy: TransportedCopy;
  presence: PresenceTransport;
}) => LoroRoomTransport;

export type DocumentSessionOptions = {
  room: DocumentRoom;
  live?: DocumentSession;
  persistence: { kind: "indexeddb"; key: string; granted: Promise<boolean> } | { kind: "none" };
  transportFactory?: DocumentSessionTransportFactory;
  persistSchemaFence?: (fence: SchemaFence) => void;
  access?: RoomAccess | null;
  onUndeliveredTabWrites?: () => void;
  onCopyRefused?: () => Promise<void>;
};

const noop = () => {};

type Listener = (snapshot: DocumentSessionSnapshot) => void;

type BatchSource = "stored" | "tab" | ServerBatch;

export class DocumentSession {
  readonly roomKey: string;
  readonly room: DocumentRoom;
  readonly documentId: string;
  readonly peer = freshPeerId();
  readonly docs: RoomDocs;
  readonly history: DocumentHistory;

  private readonly copy: LocalRoomCopy;
  private discard: Promise<void> | null = null;
  private readonly storeName: string | null;
  private initializedLocally = false;
  private transportProvider: LoroRoomTransport | null = null;
  private transportAttachmentPending = false;
  private readonly listeners = new Set<Listener>();
  private readonly contentListeners = new Set<() => void>();
  private readonly unsubscribers: (() => void)[] = [];
  private destroyed = false;
  private destroyPromise: Promise<void> | null = null;
  private localPersistenceSynced = false;
  private transportAcknowledged = false;
  private transportSynced = false;
  // A batch the server sent counts too: a session let go before it is saved leaves it beyond the mark.
  private readonly unsaved = new Map<DocKey, DocVersion>();
  // Only edits authored in this tab: used to detect when acknowledged local edits go unsaved past the server's window.
  private readonly localUnsaved = new Map<DocKey, DocVersion>();
  private saveOverdueTimer: ReturnType<typeof setTimeout> | undefined;
  private tabQuietTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly onUndeliveredTabWrites: () => void;
  private readonly onCopyRefused: (() => Promise<void>) | undefined;
  private status: DocumentSessionStatus = "detached";
  private serverHasLocalChanges = false;
  private saveFailed = false;
  private emittedKey = "";
  private transportState: RoomConnectionState | null = null;
  private access: RoomAccess | null = null;
  private readOnlyWhy: ClosedOwnerWhy | undefined;
  private readonly saved = new Map<DocKey, DocVersion>();
  private holdsUndeliverable = false;
  private inert = false;
  private importing = false;
  private readonly unregisterDraft: () => void;
  private boundEditors = 0;
  private readonly unbound = new Set<() => void>();
  private schemaFence: SchemaFence | null = null;
  private readonly persistSchemaFence: ((fence: SchemaFence) => void) | undefined;
  private readonly localPresence: LocalPresence;
  private presenceHeldForTransport = false;
  private presenceHeldForPageHide = false;
  private readonly onPageHide = () => {
    if (this.presenceHeldForPageHide) return;
    this.presenceHeldForPageHide = true;
    this.localPresence.suspend();
  };
  private readonly onPageShow = () => {
    if (!this.presenceHeldForPageHide) return;
    this.presenceHeldForPageHide = false;
    this.localPresence.resume();
  };
  private readonly localPersistenceSyncedPromise: Promise<void>;
  private readonly transportAttachedPromise: Promise<void>;
  private resolveTransportAttached!: () => void;
  private readonly lifecycleCompletedPromise: Promise<void>;
  private resolveLifecycleCompleted!: () => void;

  constructor({
    room,
    live,
    persistence,
    transportFactory,
    persistSchemaFence,
    access = null,
    onUndeliveredTabWrites = noop,
    onCopyRefused,
  }: DocumentSessionOptions) {
    if ((room.kind === "fork") !== (live !== undefined))
      throw new Error("a fork session takes its Live session, and only a fork session does");
    this.roomKey = loroRoomName(room);
    this.access = access;
    this.onUndeliveredTabWrites = onUndeliveredTabWrites;
    this.onCopyRefused = onCopyRefused;
    this.room = room;
    this.documentId = room.documentId;
    this.docs = live
      ? RoomDocs.draftOf(live.docs, this.peer)
      : RoomDocs.create(documentShape(), this.peer);
    this.unregisterDraft = live
      ? registerDraft(this.docs, (changes) => this.publish(changes))
      : noop;
    this.history = new DocumentHistory(this.docs, (changes) => this.publish(changes));
    this.persistSchemaFence = persistSchemaFence;
    this.localPresence = createLocalPresence(this.peer);
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", this.onPageHide);
      window.addEventListener("pageshow", this.onPageShow);
    }
    this.storeName = persistence.kind === "indexeddb" ? persistence.key : null;
    this.copy = new LocalRoomCopy({
      docs: this.docs,
      name: this.storeName,
      persist: persistence.kind === "indexeddb" ? persistence.granted : false,
      onTabBatch: (batch) => this.onTabBatch(batch),
    });
    this.transportAttachedPromise = new Promise((resolve) => {
      this.resolveTransportAttached = resolve;
    });
    this.lifecycleCompletedPromise = new Promise((resolve) => {
      this.resolveLifecycleCompleted = resolve;
    });
    this.localPersistenceSyncedPromise = this.loadLocalCopy();
    if (transportFactory) this.attachTransport(transportFactory);
    this.emit();
  }

  /**
   * Every local write, from any writer in this tab (the editor, Undo, a command run here): store
   * it, tell the other tabs, send it. A read room sends nothing; its writes stay in the copy and
   * count as undeliverable.
   */
  publish(changes: readonly DocChange[]): void {
    if (this.destroyed || changes.length === 0) return;
    this.publishBatch(encodeChanges(changes));
    if (!this.importing && !this.docs.live)
      forwardLocalWrite(
        this.docs,
        changes.map((change) => change.key),
      );
  }

  writeDocument(doc: Node): void {
    if (this.destroyed || this.docs.isFreed) return;
    this.publishDocumentWrite(() => writeProseMirror(this.docs, doc, { origin: UNTRACKED_ORIGIN }));
  }

  writeCodeText(text: string, language: string): void {
    if (this.destroyed || this.docs.isFreed) return;
    this.publishDocumentWrite(() =>
      writeCodeBlock(this.docs, text, language, { origin: UNTRACKED_ORIGIN }),
    );
  }

  async replaceCodeText(text: string, language = "source"): Promise<void> {
    await this.whenSynced();
    if (!this.transportSynced || !this.canDeliverUnsentEdits() || this.inert || this.schemaFence)
      throw new Error("The document is not synced and writable");
    this.history.steps.beforeWrite(null, { joins: false });
    this.publishDocumentWrite(() => {
      const changes = writeCodeBlock(this.docs, text, language, { origin: "editor" });
      this.history.steps.record(changes.filter(({ key }) => key !== STRUCTURE_KEY));
      this.history.steps.endStep();
      return changes;
    });
    this.history.changed();
  }

  private publishDocumentWrite(write: () => readonly DocChange[]): void {
    const notify = prepareLocalChange(this.docs);
    const changes = write();
    this.publish(changes);
    notify(changes.map((change) => change.key));
  }

  private publishBatch(batch: Uint8Array): void {
    const end = batchEnd(batch);
    mergeVersion(this.unsaved, end);
    mergeVersion(this.localUnsaved, end);
    this.copy.append(batch);
    this.contentChanged();
    if (this.inert) return;
    this.copy.postToTabs(batch);
    if (this.access === "read") {
      this.holdsUndeliverable = this.computeUndeliverable();
      this.recomputeStatus();
      return;
    }
    this.transportProvider?.send(batch);
    this.recomputeStatus();
  }

  private importRemote(batch: Uint8Array, source: BatchSource): void {
    if (this.destroyed || this.docs.isFreed) return;
    this.importing = true;
    try {
      const landing = source === "landing";
      importRemoteUpdate(this.docs, batch, (changes) => this.publish(changes), landing);
    } catch (error) {
      reportError(error);
      return;
    } finally {
      this.importing = false;
    }
    if (source === "catch-up" || source === "landing") {
      mergeVersion(this.unsaved, batchEnd(batch));
      this.copy.append(batch);
    }
    this.contentChanged();
  }

  subscribeContent(listener: () => void): () => void {
    this.contentListeners.add(listener);
    return () => this.contentListeners.delete(listener);
  }

  private contentChanged(): void {
    for (const listener of [...this.contentListeners]) listener();
  }

  private async loadLocalCopy(): Promise<void> {
    await this.copy.load((loaded) => {
      if (loaded.snapshots.size > 0) this.importRemote(encodeEnvelope(loaded.snapshots), "stored");
      for (const batch of loaded.updates) this.importRemote(batch, "stored");
      this.forwardFromLive();
      const mark = loaded.meta.get(SAVED_META);
      if (mark instanceof Uint8Array) mergeVersion(this.saved, decodeRoomVersion(mark));
      this.initializedLocally = loaded.meta.get(INITIALIZED_META) === true;
    });
    if (!this.destroyed) {
      this.countStored();
      if (this.copy.isStored) this.startTabs();
    }
    this.localPersistenceSynced = true;
    this.recomputeStatus();
  }

  /** The copy's stored ops beyond the server's stored mark: one pass over the document, at open. */
  private countStored(): void {
    const stored = [...this.docs.version()].filter(
      ([key, version]) => !docCovers(this.saved.get(key), version),
    );
    mergeVersion(this.unsaved, new Map(stored));
  }

  private forwardFromLive(): void {
    if (!this.docs.live || this.docs.isFreed) return;
    const notify = prepareLocalChange(this.docs);
    const forwarded = this.docs.forward();
    if (forwarded.restore.length) this.publish(forwarded.restore);
    notify(forwarded.changed);
  }

  private startTabs(): void {
    if (this.inert || this.discard || this.destroyed) return;
    this.copy.startTabs();
  }

  private onTabBatch(batch: Uint8Array): void {
    this.importRemote(batch, "tab");
    mergeVersion(this.unsaved, batchEnd(batch));
    this.recomputeStatus();
    clearTimeout(this.tabQuietTimer);
    this.tabQuietTimer = setTimeout(
      () => void this.tabsQuiet().catch((error: unknown) => reportError(error)),
      TAB_QUIET_MS,
    );
  }

  private async tabsQuiet(): Promise<void> {
    if (this.transportProvider) {
      if (this.hasUnacknowledgedEdits()) this.transportProvider.sendLacking();
      return;
    }
    const mark = await this.copy.readMeta(SAVED_META);
    if (this.destroyed || this.transportProvider) return;
    if (mark instanceof Uint8Array) mergeVersion(this.saved, decodeRoomVersion(mark));
    this.recomputeStatus();
    if (this.hasUnacknowledgedEdits()) this.onUndeliveredTabWrites();
  }

  private stopTabs(): void {
    clearTimeout(this.tabQuietTimer);
    this.copy.stopTabs();
  }

  attachTransport(transportFactory: DocumentSessionTransportFactory): void {
    if (this.destroyed)
      throw new Error(`Cannot attach transport to destroyed room: ${this.roomKey}`);
    if (this.inert) return;
    if (this.transportProvider || this.transportAttachmentPending)
      throw new Error(`Transport already attached to room: ${this.roomKey}`);
    this.transportAttachmentPending = true;
    this.recomputeStatus();
    void this.waitForLocalPersistenceTransportGate().then(() => {
      if (
        !this.destroyed &&
        !this.inert &&
        this.resetDisposition === null &&
        this.transportAttachmentPending
      )
        this.connectTransport(transportFactory);
    });
  }

  private connectTransport(transportFactory: DocumentSessionTransportFactory): void {
    this.resumePresenceForTransport();
    const provider = transportFactory({
      room: this.room,
      peer: this.peer,
      copy: this.copy.transportPort((batch, source) => {
        this.importRemote(batch, source);
        this.recomputeStatus();
      }),
      presence: this.localPresence.transport,
    });
    this.transportAttachmentPending = false;
    this.transportProvider = provider;
    this.resolveTransportAttached();
    this.unsubscribers.push(
      provider.subscribeStatus((state) => {
        this.transportState = state;
        if (state.kind === "unauthorized" || state.kind === "reset") this.stopTabs();
        if (
          state.kind === "reset" &&
          state.reason === LORO_JOIN_ERROR.CLIENT_SCHEMA_SUPERSEDED.appCode
        ) {
          requireReload();
          this.raiseSchemaFence({ reason: "client-superseded" });
        }
        if (
          !this.discard &&
          this.onCopyRefused &&
          ((state.kind === "reset" && state.disposition === "removed") ||
            (state.kind === "terminal" && state.reason === LORO_ROOM_ERROR.CORRUPT_UPDATE.reason) ||
            (state.kind === "unauthorized" &&
              state.reason === LORO_JOIN_ERROR.PERMISSION_DENIED.appCode &&
              state.code === LORO_JOIN_ERROR.PERMISSION_DENIED.code))
        ) {
          this.discard = this.discardLocalCopy(this.onCopyRefused);
          void this.discard.catch(reportError);
        }
        if (historyCutOff(state)) this.holdsUndeliverable = this.computeUndeliverable();
        this.recomputeStatus();
      }),
      provider.subscribeAccess((access, readOnlyWhy) => {
        this.access = access;
        this.readOnlyWhy = readOnlyWhy;
        this.holdsUndeliverable = access === "read" && this.computeUndeliverable();
        this.recomputeStatus();
        this.emit();
      }),
      provider.subscribeServerAcknowledgement((acknowledged) => {
        this.transportAcknowledged = acknowledged;
        this.recomputeStatus();
      }),
      provider.subscribeSaved(() => {
        const advancedLocal = this.noteSaved();
        this.recomputeStatus(advancedLocal);
      }),
    );
    void this.watchTransportSync(provider);
    this.recomputeStatus();
    this.emit();
  }

  get refusedCopyDeletion(): Promise<void> | null {
    return this.discard;
  }

  private async discardLocalCopy(remove: () => Promise<void>): Promise<void> {
    await this.localPersistenceSyncedPromise;
    await this.copy.release();
    await remove();
  }

  private noteSaved(): boolean {
    const provider = this.transportProvider;
    if (!provider || this.docs.isFreed) return false;
    const known = provider.savedVersion();
    let advancedLocal = false;
    for (const [key, version] of this.localUnsaved) {
      const incoming = known.get(key);
      if (!incoming) continue;
      const prev = this.saved.get(key);
      for (const peer of version.keys()) {
        if ((incoming.get(peer) ?? 0) > (prev?.get(peer) ?? 0)) {
          advancedLocal = true;
          break;
        }
      }
      if (advancedLocal) break;
    }
    if (versionCovers(this.saved, known)) return advancedLocal;
    mergeVersion(this.saved, known);
    this.copy.markSaved(this.saved);
    return advancedLocal;
  }

  private pruneLocalUnsaved(): void {
    const saved = this.transportProvider?.savedVersion() ?? this.saved;
    for (const [key, version] of this.localUnsaved) {
      if (docCovers(saved.get(key), version)) this.localUnsaved.delete(key);
    }
  }

  private hasAcknowledgedLocalUnsaved(status: DocumentSessionStatus): boolean {
    if (this.access === "read" || status !== "synced" || !this.transportProvider) return false;
    const server = this.transportProvider.serverVersion();
    const saved = this.transportProvider.savedVersion();
    for (const [key, local] of this.localUnsaved) {
      const serverDoc = server.get(key);
      if (!serverDoc) continue;
      const savedDoc = saved.get(key);
      for (const peer of local.keys()) {
        if ((serverDoc.get(peer) ?? 0) > (savedDoc?.get(peer) ?? 0)) return true;
      }
    }
    return false;
  }

  private clearSaveOverdue(): void {
    clearTimeout(this.saveOverdueTimer);
    this.saveOverdueTimer = undefined;
    this.saveFailed = false;
  }

  private updateSaveOverdue(status: DocumentSessionStatus, savedAdvancedLocal: boolean): void {
    this.pruneLocalUnsaved();
    if (!this.hasAcknowledgedLocalUnsaved(status)) {
      this.clearSaveOverdue();
      return;
    }
    if (savedAdvancedLocal) this.clearSaveOverdue();
    if (!this.saveFailed && !this.saveOverdueTimer) {
      this.saveOverdueTimer = setTimeout(() => {
        this.saveOverdueTimer = undefined;
        if (this.destroyed) return;
        this.pruneLocalUnsaved();
        if (this.hasAcknowledgedLocalUnsaved(this.deriveStatus())) {
          this.saveFailed = true;
          this.recomputeStatus();
        }
      }, SAVE_OVERDUE_MS);
    }
  }

  private computeUndeliverable(): boolean {
    const server = this.transportProvider?.serverVersion() ?? this.saved;
    return wordsBeyond(this.docs, server);
  }

  private async watchTransportSync(provider: LoroRoomTransport): Promise<void> {
    await provider.whenSynced;
    if (this.destroyed || provider !== this.transportProvider) return;
    this.transportSynced = true;
    this.recomputeStatus();
    await this.whenLocalPersistenceSynced();
    this.markContentInitialized();
  }

  detachTransport(): void {
    this.transportAttachmentPending = false;
    const previous = this.transportProvider;
    if (this.destroyed || !previous) {
      this.recomputeStatus();
      return;
    }
    this.noteSaved();
    for (const stop of this.unsubscribers.splice(0)) stop();
    if (!this.presenceHeldForTransport) {
      this.presenceHeldForTransport = true;
      this.localPresence.suspend();
    }
    this.transportProvider = null;
    this.transportState = null;
    this.transportAcknowledged = false;
    this.transportSynced = false;
    this.status = "detached";
    this.serverHasLocalChanges = false;
    this.clearSaveOverdue();
    previous.destroy();
    this.emit();
  }

  restartTransport(transportFactory: DocumentSessionTransportFactory): void {
    if (this.destroyed)
      throw new Error(`Cannot restart transport for destroyed room: ${this.roomKey}`);
    this.detachTransport();
    this.attachTransport(transportFactory);
    this.startTabs();
  }

  get resetDisposition(): ResetDisposition | null {
    return this.transportState?.kind === "reset" ? this.transportState.disposition : null;
  }

  unacknowledgedVersion(): RoomVersion {
    const received = this.transportProvider?.serverVersion() ?? this.saved;
    return new Map(
      [...this.unsaved].filter(([key, version]) => !docCovers(received.get(key), version)),
    );
  }

  async whenSentAcknowledged(signal?: AbortSignal, want?: RoomVersion): Promise<boolean> {
    const attaching = () =>
      !this.destroyed &&
      !this.inert &&
      (!this.localPersistenceSynced || this.transportAttachmentPending);
    if (attaching() && !signal?.aborted)
      await new Promise<void>((resolve) => {
        const finish = () => {
          signal?.removeEventListener("abort", finish);
          stop();
          resolve();
        };
        const stop = this.subscribe(() => {
          if (!attaching()) finish();
        });
        signal?.addEventListener("abort", finish, { once: true });
      });
    if (signal?.aborted || this.destroyed || this.inert) return false;
    if (!want && !this.hasUnacknowledgedEdits()) return true;
    if (!this.transportProvider || (!want && this.access === "read")) return false;
    const delivered = await this.transportProvider.whenSentAcknowledged(signal, want);
    return delivered && (this.access !== "read" || !this.hasUnacknowledgedEdits());
  }

  undeliverableWords(): boolean {
    return this.holdsUndeliverable && this.computeUndeliverable();
  }

  get replaced(): boolean {
    return this.inert;
  }

  makeInert(): void {
    this.inert = true;
    this.transportAttachmentPending = false;
    this.stopTabs();
    this.recomputeStatus();
    this.detachTransport();
  }

  private hasUnacknowledgedEdits(): boolean {
    // Until the copy loads, what it stores is uncounted, not absent.
    if (!this.localPersistenceSynced) return true;
    const received = this.transportProvider?.serverVersion() ?? this.saved;
    for (const [key, version] of this.unsaved)
      if (!docCovers(received.get(key), version)) return true;
    return false;
  }

  hasUnsavedEdits(): boolean {
    if (!this.localPersistenceSynced) return true;
    const saved = this.transportProvider?.savedVersion() ?? this.saved;
    for (const [key, version] of this.unsaved) {
      if (!docCovers(saved.get(key), version)) return true;
      this.unsaved.delete(key);
    }
    return false;
  }

  canDeliverUnsentEdits(): boolean {
    return !this.isRoomEnded() && this.access !== "read";
  }

  isRoomEnded(): boolean {
    return (
      this.destroyed || this.status === "access-lost" || this.transportState?.kind === "terminal"
    );
  }

  private waitForLocalPersistenceTransportGate(): Promise<void> {
    return new Promise((resolve) => {
      const timeout = setTimeout(resolve, LOCAL_PERSISTENCE_TRANSPORT_TIMEOUT_MS);
      void this.localPersistenceSyncedPromise.finally(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }

  getSnapshot(): DocumentSessionSnapshot {
    return {
      documentId: this.documentId,
      roomKey: this.roomKey,
      room: this.room,
      status: this.status,
      serverHasLocalChanges: this.serverHasLocalChanges,
      saveFailed: this.saveFailed,
      connectionState: this.transportState,
      access: this.access,
      ...(this.readOnlyWhy ? { readOnlyWhy: this.readOnlyWhy } : {}),
      schemaFence: this.schemaFence,
      copyDiscarded: this.discard !== null,
      holdsUndeliverableEdits: this.holdsUndeliverable,
    };
  }

  bindEditor(construct: () => Editor): { editor: Editor; release: () => void } {
    if (this.destroyed) throw new Error("Cannot bind an editor to a destroyed session");
    const editor = construct();
    this.boundEditors += 1;
    let released = false;
    return {
      editor,
      release: () => {
        if (released) return;
        released = true;
        this.boundEditors -= 1;
        if (this.boundEditors === 0) for (const done of [...this.unbound]) done();
      },
    };
  }

  whenUnbound(): Promise<void> {
    if (this.boundEditors === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        this.unbound.delete(done);
        resolve();
      };
      this.unbound.add(done);
    });
  }

  raiseSchemaFence(fence: SchemaFence): void {
    if (this.destroyed || this.schemaFence) return;
    this.schemaFence = fence;
    this.stopTabs();
    this.persistSchemaFence?.(fence);
    this.localPresence.suspend();
    this.emit();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  whenSynced(): Promise<void> {
    const syncSequence = async () => {
      await this.localPersistenceSyncedPromise;
      await this.transportAttachedPromise;
      await this.transportProvider?.whenSynced;
    };
    return Promise.race([syncSequence(), this.lifecycleCompletedPromise]);
  }

  whenLocalPersistenceSynced(): Promise<void> {
    return Promise.race([this.localPersistenceSyncedPromise, this.lifecycleCompletedPromise]);
  }

  waitForCurrentSync(timeoutMs: number): Promise<void> {
    if (this.status === "synced" || this.status === "access-lost" || this.status === "destroyed")
      return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      let unsubscribe: (() => void) | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        unsubscribe?.();
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      unsubscribe = this.subscribe((snapshot) => {
        if (
          snapshot.status === "synced" ||
          snapshot.status === "access-lost" ||
          snapshot.status === "destroyed"
        )
          finish();
      });
    });
  }

  get persistenceName(): string | null {
    return this.storeName;
  }

  async hasInitializedLocalContent(): Promise<boolean> {
    await this.whenLocalPersistenceSynced();
    return !this.destroyed && this.copy.isStored && this.initializedLocally;
  }

  private markContentInitialized(): void {
    if (!this.copy.isStored) return;
    this.initializedLocally = true;
    this.copy.putMeta(INITIALIZED_META, true);
  }

  get presence(): LocalPresenceFields {
    return this.localPresence;
  }

  private resumePresenceForTransport(): void {
    if (!this.presenceHeldForTransport) return;
    this.presenceHeldForTransport = false;
    this.localPresence.resume();
  }

  /**
   * Tear down: the transport, the other tabs' channel, the store (after its writes land and a
   * last compaction), presence, history, and last the docs, which are WASM memory only `free()`
   * releases. Editors must be destroyed first (the registry waits for `whenUnbound`).
   */
  destroy(): Promise<void> {
    if (this.destroyPromise) return this.destroyPromise;
    this.destroyed = true;
    this.stopTabs();
    this.resolveTransportAttached();
    this.resolveLifecycleCompleted();
    this.status = "destroyed";
    this.serverHasLocalChanges = false;
    this.clearSaveOverdue();
    this.emit();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.onPageHide);
      window.removeEventListener("pageshow", this.onPageShow);
    }
    this.noteSaved();
    for (const stop of this.unsubscribers.splice(0)) stop();
    this.transportProvider?.destroy();
    this.transportProvider = null;
    this.localPresence.release();
    this.unregisterDraft();
    this.history.destroy();
    const closed = this.copy.close();
    this.destroyPromise = (async () => {
      await closed;
      await this.localPersistenceSyncedPromise.catch(noop);
      await this.discard?.catch(noop);
      this.docs.free();
      this.listeners.clear();
    })();
    return this.destroyPromise;
  }

  private recomputeStatus(savedAdvancedLocal = false): void {
    if (this.destroyed) return;
    const next = this.deriveStatus();
    this.updateSaveOverdue(next, savedAdvancedLocal);
    const acknowledged =
      next === "synced" &&
      (this.access === "read" ? !this.holdsUndeliverable : this.transportAcknowledged);
    const key = `${next}|${acknowledged}|${this.saveFailed}|${this.holdsUndeliverable}|${this.hasUnsavedEdits()}`;
    if (key === this.emittedKey && this.transportState === this.lastEmittedState) return;
    this.emittedKey = key;
    this.lastEmittedState = this.transportState;
    this.status = next;
    this.serverHasLocalChanges = acknowledged;
    this.emit();
  }

  private lastEmittedState: RoomConnectionState | null = null;

  private deriveStatus(): DocumentSessionStatus {
    if (!this.transportProvider) return this.transportAttachmentPending ? "syncing" : "detached";
    const state = this.transportState;
    if (!state) return "syncing";
    if (state.kind === "unauthorized" || state.kind === "reset") return "access-lost";
    if (!this.localPersistenceSynced) return "syncing";
    switch (syncStatusOf(state, this.transportProvider.synced)) {
      case "synced":
        return "synced";
      case "waiting":
        return "syncing";
      default:
        return "offline";
    }
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}
