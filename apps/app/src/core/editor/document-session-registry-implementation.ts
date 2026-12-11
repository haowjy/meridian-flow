import type { DraftId } from "@meridian/contracts";
import { type AccountId, type DocumentRoom, loroRoomName } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { ConnectivityHintsPort } from "@/core/transport/connectivity-hints";
import type { RoomAccess } from "@/core/transport/loro-room-transport";
import type { DocumentSession, DocumentSessionTransportFactory } from "./document-session";
import type {
  DocumentSessionLease,
  RetainedLiveDocumentReference,
  RoomAcknowledgement,
  RoomAcknowledgementScope,
} from "./document-session-registry";
import type { DocumentSessionRuntime } from "./document-session-runtime";
import { DocumentSessionTeardownOwner } from "./document-session-teardown-owner";
import {
  type CopyHold,
  documentSessionPersistenceKey,
  incarnationName,
  LocalDocumentCopies,
} from "./local-document-copies";
import { readSchemaFenceQuarantine, writeSchemaFenceQuarantine } from "./schema-fence";

let cachedRuntime: DocumentSessionRuntime | null = null;
let runtimePromise: Promise<DocumentSessionRuntime> | null = null;

function loadDocumentSessionRuntime(): Promise<DocumentSessionRuntime> {
  if (cachedRuntime) return Promise.resolve(cachedRuntime);
  runtimePromise ??= import("./document-session-runtime").then(
    (m) => {
      cachedRuntime = m.documentSessionRuntime;
      return m.documentSessionRuntime;
    },
    (error) => {
      runtimePromise = null;
      throw error;
    },
  );
  return runtimePromise;
}

export type DocumentSessionTransportSource =
  | DocumentSessionTransportFactory
  | {
      onAccountChanged: () => void;
      connectivityHints?: ConnectivityHintsPort;
    };

const SESSION_SOFT_CAP = 50;
const SESSION_TEARDOWN_GRACE_MS = 3_000;
const KEPT_FOR_UNDO_CAP = 8;
const UNSENT_EDITS_HOLD_MAX_MS = 10 * 60_000;

type Phase =
  | { kind: "open" }
  | { kind: "grace"; stop: () => void }
  | { kind: "holding"; stop: () => void }
  | { kind: "kept"; changed: number; stop: () => void };

const OPEN: Phase = { kind: "open" };

type Slot = {
  session: DocumentSession;
  copy: { key: string; incarnation: number; hold: Promise<CopyHold> };
  phase: Phase;
};

type Room = { room: DocumentRoom; slot: Slot | null };

type DocumentEntry = { live: Room; forks: Map<DraftId, Room>; projects: Set<ProjectId> };

export class DocumentSessionRegistry {
  private closeAttempt: Promise<void> | null = null;
  private readonly copies: LocalDocumentCopies;
  private readonly teardownOwner = new DocumentSessionTeardownOwner(
    () => new Error("Live session teardown is unfinished"),
  );
  private readonly documents = new Map<DocumentId, DocumentEntry>();
  private readonly retainedByOwner = new Map<string, Map<string, DocumentSessionLease>>();
  private readonly retainedObservers = new Set<
    (snapshot: readonly RetainedLiveDocumentReference[]) => void
  >();
  private undoClock = 0;
  private acknowledgementWaits = 0;
  private sessionCapWarningEmitted = false;
  private readonly droppedTypingObservers = new Set<() => void>();
  private readonly replacementObservers = new Map<
    string,
    Set<(session: DocumentSession) => void>
  >();

  constructor(
    private readonly accountId: AccountId,
    private readonly accountClosing: AbortSignal,
    private readonly transportSource: DocumentSessionTransportSource,
    private readonly signedIn: () => boolean,
  ) {
    this.copies = new LocalDocumentCopies(accountId);
  }

  async ensureReady(): Promise<void> {
    await loadDocumentSessionRuntime();
  }

  private requireRuntime(): DocumentSessionRuntime {
    if (!cachedRuntime) {
      throw new Error("DocumentSessionRegistry runtime not loaded; call ensureReady() first");
    }
    return cachedRuntime;
  }

  private transportFactory(): DocumentSessionTransportFactory {
    if (typeof this.transportSource === "function") return this.transportSource;
    const { onAccountChanged, connectivityHints } = this.transportSource;
    const createTransport = this.requireRuntime().createLoroRoomTransport;
    return (options) =>
      createTransport({
        ...options,
        account: this.accountId,
        onAccountChanged,
        connectivityHints,
      });
  }

  admit(projectId: ProjectId, documentId: DocumentId, draftId?: DraftId): DocumentSessionLease {
    this.requireAccountOpen();
    if (draftId !== undefined) this.admit(projectId, documentId);
    const room: DocumentRoom =
      draftId === undefined ? { kind: "live", documentId } : { kind: "fork", draftId, documentId };
    this.teardownOwner.assertAvailable(loroRoomName(room));
    this.roomFor(room, projectId);
    return Object.freeze({ accountId: this.accountId, projectId, documentId, room });
  }

  openSession(room: DocumentRoom): DocumentSession | null {
    return this.find(room)?.slot?.session ?? null;
  }

  async clearLocalCopy(documentId: DocumentId): Promise<void> {
    this.requireAccountOpen();
    const document = this.documents.get(documentId);
    if (document) {
      let retainedChanged = false;
      for (const room of roomsOf(document)) {
        const key = loroRoomName(room.room);
        for (const retained of this.retainedByOwner.values())
          retainedChanged = retained.delete(key) || retainedChanged;
      }
      if (retainedChanged) this.publishRetainedLiveDocuments();
      await this.retireDocument(document);
    }
    await this.copies.clear(documentId, () => this.dropWords());
  }

  async settleUnsentEdits(timeoutMs: number, { storedCopies = true } = {}): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    const seen = new Set<DocumentSession>();
    let scanDue = storedCopies;
    let waited = false;
    for (;;) {
      if (scanDue) {
        const stored = await this.openStoredUnsent(deadline);
        if (!stored || stored.some((room) => !this.openSession(room))) return false;
        scanDue = false;
      }
      if (this.accountClosing.aborted) return false;
      const open = new Set(this.slots().map(({ session }) => session));
      for (const session of seen)
        if (
          !open.has(session) &&
          !session.replaced &&
          !session.refusedCopyDeletion &&
          session.hasUnsavedEdits()
        )
          return false;
      const pending = [...open].filter(
        (session) =>
          !session.replaced &&
          !session.refusedCopyDeletion &&
          session.hasUnsavedEdits() &&
          session.canDeliverUnsentEdits(),
      );
      if (pending.length === 0) {
        if (storedCopies && waited) {
          waited = false;
          scanDue = true;
          continue;
        }
        return true;
      }
      if (Date.now() >= deadline) return false;
      for (const session of pending) seen.add(session);
      await nextEmit(pending, deadline);
      waited = true;
    }
  }

  async deliverStoredCopies(): Promise<void> {
    const { unsent } = await this.storedUnsent();
    for (const room of withLiveRooms(unsent.map(({ room }) => room))) this.openToDeliver(room);
  }

  private async openStoredUnsent(deadline: number): Promise<DocumentRoom[] | null> {
    const { unsent, unreadable } = await this.storedUnsent();
    if (unreadable) return null;
    const rooms = withLiveRooms(unsent.map(({ room }) => room));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = await Promise.race([
      Promise.all(rooms.map((room) => this.teardownOwner.drain(loroRoomName(room)))).then(
        () => true,
        (error: unknown) => {
          reportError(error);
          return false;
        },
      ),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), deadline - Date.now());
      }),
    ]);
    clearTimeout(timer);
    if (!drained || this.accountClosing.aborted) return null;
    const current = new Set((await this.copies.currentCopies()).map(({ name }) => name));
    const remaining = unsent.filter(({ name }) => current.has(name)).map(({ room }) => room);
    for (const room of withLiveRooms(remaining)) this.openToDeliver(room);
    return remaining;
  }

  private async storedUnsent(): Promise<{
    unsent: { name: string; room: DocumentRoom }[];
    unreadable: boolean;
  }> {
    const unsent: { name: string; room: DocumentRoom }[] = [];
    let unreadable = false;
    const copies = await this.copies.currentCopies();
    if (copies.length === 0) return { unsent, unreadable };
    const { storedOpsBeyondMark } = await loadDocumentSessionRuntime();
    // One at a time: holding every copy's bytes at once costs their sum.
    for (const { name, room } of copies) {
      if (this.openSession(room)) continue;
      try {
        if (await this.copies.holds(name, storedOpsBeyondMark)) unsent.push({ name, room });
      } catch (error) {
        reportError(error);
        unreadable = true;
      }
    }
    return { unsent, unreadable };
  }

  private openToDeliver(room: DocumentRoom): void {
    if (this.accountClosing.aborted || !this.signedIn()) return;
    if (this.openSession(room) || this.teardownOwner.retiring(loroRoomName(room))) return;
    if (room.kind === "fork" && !this.openSession({ kind: "live", documentId: room.documentId }))
      return;
    const target = this.roomFor(room);
    this.open(target);
    this.scheduleTeardownIfUnretained(target);
  }

  observeLocalCopies(observer: (documents: ReadonlySet<DocumentId>) => void): () => void {
    return this.copies.observe(observer);
  }

  get(lease: DocumentSessionLease): DocumentSession {
    return this.open(this.requireLease(lease));
  }

  unacknowledgedRooms(
    projectId: ProjectId,
    includes: RoomAcknowledgementScope["includesRoom"],
  ): RoomAcknowledgement[] {
    return this.rooms().flatMap(({ room, slot }) => {
      if (!slot || !this.documents.get(room.documentId)?.projects.has(projectId) || !includes(room))
        return [];
      const version = slot.session.unacknowledgedVersion();
      return version.size ? [{ room, version }] : [];
    });
  }

  async whenSentAcknowledged(
    projectId: ProjectId,
    scope: RoomAcknowledgementScope | readonly RoomAcknowledgement[],
    signal: AbortSignal,
  ): Promise<boolean> {
    const wait = new AbortController();
    const pending = AbortSignal.any([wait.signal, this.accountClosing, signal]);
    if (pending.aborted) return false;
    const targets =
      "includesRoom" in scope
        ? [...(await this.pressRoomsToAcknowledge(scope)), ...(scope.required ?? [])]
        : scope;
    if (pending.aborted || targets.length === 0) return !pending.aborted;
    await this.ensureReady();
    if (pending.aborted) return false;
    const byRoom = new Map(targets.map((target) => [loroRoomName(target.room), target]));
    const rooms = new Map(
      withLiveRooms(targets.map(({ room }) => room)).map((room) => [loroRoomName(room), room]),
    );
    const leases = [...rooms.values()].map((room) =>
      this.admit(projectId, room.documentId, room.kind === "fork" ? room.draftId : undefined),
    );
    const owner = `acknowledge:${++this.acknowledgementWaits}`;
    this.retain(owner, leases);
    try {
      await Promise.all(
        leases.map((lease) => {
          const session = this.get(lease);
          const target = byRoom.get(loroRoomName(lease.room));
          if (!target) return undefined;
          return session.whenSentAcknowledged(pending, target.version).then((delivered) => {
            if (!delivered) wait.abort();
          });
        }),
      );
      return !pending.aborted;
    } finally {
      wait.abort();
      this.release(owner);
    }
  }

  private async pressRoomsToAcknowledge({ includesRoom }: RoomAcknowledgementScope) {
    const copies = await this.copies.currentCopies();
    const byRoom = new Map(copies.map((copy) => [loroRoomName(copy.room), copy]));
    const candidates = [
      ...this.rooms().flatMap(({ room, slot }) => (slot ? [room] : [])),
      ...copies.map(({ room }) => room),
    ];
    const rooms = new Map(
      withLiveRooms(candidates.filter(includesRoom)).map((room) => [loroRoomName(room), room]),
    );
    const { storedOpsBeyondMark } =
      copies.length > 0 ? await loadDocumentSessionRuntime() : { storedOpsBeyondMark: null };
    const present = await Promise.all(
      [...rooms].map(async ([key, room]) => {
        const copy = byRoom.get(key);
        return this.openSession(room) ||
          (copy && storedOpsBeyondMark && (await this.copies.holds(copy.name, storedOpsBeyondMark)))
          ? { room, version: undefined }
          : null;
      }),
    );
    return present.filter((target) => target !== null);
  }

  async restartUnavailableRoom(lease: DocumentSessionLease): Promise<boolean> {
    const room = this.requireLease(lease);
    const slot = room.slot;
    if (!slot) return false;
    const snapshot = slot.session.getSnapshot();
    if (snapshot.schemaFence || snapshot.status === "detached") return false;
    if (
      snapshot.status !== "access-lost" &&
      snapshot.connectionState?.kind !== "terminal" &&
      snapshot.connectionState?.kind !== "disconnected" &&
      slot.session.resetDisposition !== "removed"
    ) {
      return false;
    }
    this.enter(slot, OPEN);
    try {
      if (slot.session.refusedCopyDeletion) {
        await slot.session.refusedCopyDeletion;
        await this.replaceRoom(slot.session, slot.copy, false);
      } else {
        slot.session.restartTransport(this.transportFactory());
      }
    } finally {
      this.scheduleTeardownIfUnretained(room);
    }
    return true;
  }

  retain(ownerId: string, leases: Iterable<DocumentSessionLease>): void {
    const retained = new Map<string, DocumentSessionLease>();
    for (const lease of leases) {
      this.requireLease(lease);
      retained.set(loroRoomName(lease.room), lease);
    }
    this.retainedByOwner.set(ownerId, retained);
    this.reconcileRetainedSessions();
    this.publishRetainedLiveDocuments();
  }

  release(ownerId: string): void {
    if (!this.retainedByOwner.delete(ownerId)) return;
    this.reconcileRetainedSessions();
    this.publishRetainedLiveDocuments();
  }

  observeRetainedLiveDocuments(
    observer: (snapshot: readonly RetainedLiveDocumentReference[]) => void,
  ): () => void {
    this.retainedObservers.add(observer);
    this.notifyRetainedObserver(observer, this.retainedSnapshot());
    return () => this.retainedObservers.delete(observer);
  }

  close(): Promise<void> {
    if (!this.accountClosing.aborted) throw new Error("Abort the account signal before closing");
    if (this.closeAttempt) return this.closeAttempt;
    const attempt = this.retireAll();
    this.closeAttempt = attempt;
    attempt.catch(() => {
      if (this.closeAttempt === attempt) this.closeAttempt = null;
    });
    return attempt;
  }

  private retireAll(): Promise<void> {
    const hadRetainedReferences = [...this.retainedByOwner.values()].some(
      (retained) => retained.size > 0,
    );
    this.retainedByOwner.clear();
    if (hadRetainedReferences) this.publishRetainedLiveDocuments();
    this.sessionCapWarningEmitted = false;
    const documents = [...this.documents.values()];
    this.documents.clear();
    return Promise.all([
      ...documents.map((document) => this.retireDocument(document)),
      this.teardownOwner.drain(),
    ]).then(() => undefined);
  }

  /** Forks first: each reads through its Live session's docs until they are freed. */
  private async retireDocument(document: DocumentEntry): Promise<void> {
    for (const room of roomsOf(document)) if (room.slot) this.enter(room.slot, OPEN);
    const forks = [...document.forks.values()];
    document.forks.clear();
    await Promise.all(forks.map((fork) => this.retireRoom(fork)));
    const documentId = document.live.room.documentId;
    if (this.documents.get(documentId) === document) this.documents.delete(documentId);
    await this.retireRoom(document.live);
  }

  private async retireRoom(room: Room): Promise<void> {
    const slot = await this.retireSession(room);
    await this.teardownOwner.drain(loroRoomName(room.room));
    (await slot?.copy.hold)?.release();
  }

  private async retireSession(room: Room): Promise<Slot | null> {
    const slot = room.slot;
    if (!slot) return null;
    room.slot = null;
    this.enter(slot, OPEN);
    await this.teardownOwner.retire(slot.session.roomKey, slot.session);
    return slot;
  }

  private requireLease(lease: DocumentSessionLease): Room {
    this.requireAccountOpen();
    return this.leasedRoom(lease);
  }

  private leasedRoom(lease: DocumentSessionLease): Room {
    if (lease.accountId !== this.accountId) throw new Error("Lease belongs to another account");
    const room = this.find(lease.room);
    if (!room) throw new Error(`Lease is stale for ${loroRoomName(lease.room)}`);
    return room;
  }

  private find(room: DocumentRoom): Room | undefined {
    const document = this.documents.get(room.documentId);
    return room.kind === "live" ? document?.live : document?.forks.get(room.draftId);
  }

  private roomFor(room: DocumentRoom, projectId?: ProjectId): Room {
    let document = this.documents.get(room.documentId);
    if (!document) {
      document = {
        live: { room: { kind: "live", documentId: room.documentId }, slot: null },
        forks: new Map(),
        projects: new Set(),
      };
      this.documents.set(room.documentId, document);
    }
    if (projectId !== undefined) document.projects.add(projectId);
    if (room.kind === "live") return document.live;
    let fork = document.forks.get(room.draftId);
    if (!fork) {
      fork = { room, slot: null };
      document.forks.set(room.draftId, fork);
    }
    return fork;
  }

  private rooms(): Room[] {
    return [...this.documents.values()].flatMap(roomsOf);
  }

  private slots(): Slot[] {
    return this.rooms().flatMap(({ slot }) => (slot ? [slot] : []));
  }

  private roomOf(session: DocumentSession): Room | null {
    const room = this.find(session.room);
    return room?.slot?.session === session ? room : null;
  }

  private open(room: Room): DocumentSession {
    if (room.slot) this.enter(room.slot, OPEN);
    this.teardownOwner.assertAvailable(loroRoomName(room.room));
    if (room.slot) {
      const { session } = room.slot;
      if (session.getSnapshot().status === "detached") this.attachSessionTransport(session);
      return session;
    }
    const slot = this.openCopy(
      room.room,
      documentSessionPersistenceKey(this.accountId, room.room),
      null,
    );
    if (slot.copy.incarnation > 0) void this.dropOlder(slot).catch(reportError);
    room.slot = slot;
    this.attachSessionTransport(slot.session);
    this.maybeWarnLiveDocCap();
    return slot.session;
  }

  private openCopy(room: DocumentRoom, copyKey: string, access: RoomAccess | null): Slot {
    const live =
      room.kind === "fork"
        ? (this.openSession({ kind: "live", documentId: room.documentId }) ?? undefined)
        : undefined;
    const incarnation = this.copies.current(copyKey);
    // Named from the incarnation just read: another tab can advance the pointer in between.
    const name = incarnationName(copyKey, incarnation);
    const held = this.copies.hold(name).then(
      (hold) => ({ hold, granted: this.signedIn() }),
      (error: unknown) => {
        reportError(error);
        return { hold: { release: () => undefined }, granted: false };
      },
    );
    const copy = { key: copyKey, incarnation, hold: held.then(({ hold }) => hold) };
    const { DocumentSession, historyCutOff } = this.requireRuntime();
    let session!: DocumentSession;
    session = new DocumentSession({
      room,
      live,
      persistence: {
        kind: "indexeddb",
        key: name,
        granted: held.then(({ granted }) => granted),
      },
      access,
      persistSchemaFence: (fence) => writeSchemaFenceQuarantine(session.roomKey, fence),
      onUndeliveredTabWrites: () => this.deliverTabWrites(session),
      onCopyRefused: () => this.copies.discardRefused(copyKey, incarnation, () => this.dropWords()),
    });
    const quarantine = readSchemaFenceQuarantine(session.roomKey);
    if (quarantine) session.raiseSchemaFence(quarantine);
    session.subscribe((snapshot) => {
      if (snapshot.holdsUndeliverableEdits)
        this.requestReplacement(session, copy, historyCutOff(snapshot.connectionState));
    });
    session.subscribe(() => this.settleDrainedRoom(session));
    return { session, copy, phase: OPEN };
  }

  private async dropOlder({ session, copy }: Slot): Promise<void> {
    // Until the first Join the copy is not the server's, and everything would look unsent.
    await session.whenSynced();
    if (session.isRoomEnded() || session.docs.isFreed) return;
    const older = await this.copies.openOlder(copy.key, copy.incarnation);
    const server = session.docs.isFreed ? null : session.docs.version();
    const { storedWordsBeyond } = this.requireRuntime();
    await Promise.all(
      older.map(async ({ loaded, finish }) => {
        try {
          if (server && storedWordsBeyond(loaded, server)) this.dropWords();
        } finally {
          await finish();
        }
      }),
    );
  }

  /** In a microtask, never inside the session's own `emit`. */
  private requestReplacement(session: DocumentSession, copy: Slot["copy"], refused: boolean): void {
    if (session.replaced) return;
    queueMicrotask(() => void this.replaceRoom(session, copy, refused).catch(reportError));
  }

  private async replaceRoom(
    old: DocumentSession,
    copy: Slot["copy"],
    refused: boolean,
  ): Promise<void> {
    if (old.replaced || !(refused || this.roomOf(old))) return;
    const words = old.undeliverableWords();
    old.makeInert();
    if (words) this.dropWords();
    if (refused) await this.dropCopy(incarnationName(copy.key, copy.incarnation));
    await this.copies.advance(copy.key, copy.incarnation);
    const room = this.roomOf(old);
    if (!room?.slot) return;
    const replaced = room.slot;
    const next = this.install(room, this.openCopy(old.room, copy.key, old.getSnapshot().access));
    // Each fork is rebuilt over the new Live session, then the old Live session retires after them.
    const forks =
      old.room.kind === "live"
        ? [...(this.documents.get(old.room.documentId)?.forks.values() ?? [])]
        : [];
    this.retireReplaced(replaced, next, Promise.all(forks.map((fork) => this.rebuildFork(fork))));
  }

  private rebuildFork(fork: Room): Promise<void> {
    const old = fork.slot;
    if (!old) return Promise.resolve();
    old.session.makeInert();
    const next = this.install(
      fork,
      this.openCopy(old.session.room, old.copy.key, old.session.getSnapshot().access),
    );
    return this.retireReplaced(old, next);
  }

  private install(room: Room, slot: Slot): Slot {
    if (room.slot) this.enter(room.slot, OPEN);
    room.slot = slot;
    this.attachSessionTransport(slot.session);
    this.notifyReplacement(slot.session.roomKey, slot.session);
    this.scheduleTeardownIfUnretained(room);
    return slot;
  }

  /**
   * A copy is never deleted on one session's say-so: the replaced session retires once its editors
   * have gone, `after` has settled and its hold is released, and only then does the next session
   * read the older incarnations, so words another tab wrote into the same copy meanwhile come back
   * too.
   */
  private retireReplaced(replaced: Slot, next: Slot, after?: Promise<unknown>): Promise<void> {
    const retired = Promise.resolve(after)
      .then(() => this.teardownOwner.retireReplaced(replaced.session))
      .catch((error: unknown) => reportError(error))
      .then(async () => (await replaced.copy.hold).release());
    void retired.then(() => this.dropOlder(next)).catch(reportError);
    return retired;
  }

  observeReplacement(roomKey: string, observer: (session: DocumentSession) => void): () => void {
    const observers = this.replacementObservers.get(roomKey) ?? new Set();
    observers.add(observer);
    this.replacementObservers.set(roomKey, observers);
    return () => {
      observers.delete(observer);
      if (observers.size === 0) this.replacementObservers.delete(roomKey);
    };
  }

  private notifyReplacement(roomKey: string, session: DocumentSession): void {
    for (const observer of [...(this.replacementObservers.get(roomKey) ?? [])]) observer(session);
  }

  private requireAccountOpen(): void {
    if (this.accountClosing.aborted) throw new Error("Account is closing");
  }

  private attachSessionTransport(session: DocumentSession): void {
    if (session.getSnapshot().schemaFence) return;
    session.attachTransport(this.transportFactory());
  }

  observeDroppedTyping(observer: () => void): () => void {
    this.droppedTypingObservers.add(observer);
    return () => {
      this.droppedTypingObservers.delete(observer);
    };
  }

  private async dropCopy(name: string): Promise<void> {
    const { storedWordsBeyond } = await loadDocumentSessionRuntime();
    if (await this.copies.holds(name, storedWordsBeyond)) this.dropWords();
  }

  private dropWords(): void {
    for (const observer of this.droppedTypingObservers) observer();
  }

  private retainedSnapshot(): readonly RetainedLiveDocumentReference[] {
    const references = new Map<string, RetainedLiveDocumentReference>();
    for (const retained of this.retainedByOwner.values()) {
      for (const lease of retained.values()) {
        if (lease.room.kind !== "live") continue;
        const reference = Object.freeze({
          projectId: lease.projectId,
          documentId: lease.documentId,
        });
        references.set(`${lease.projectId}\0${lease.documentId}`, reference);
      }
    }
    return Object.freeze(
      [...references.values()].sort(
        (left, right) =>
          left.projectId.localeCompare(right.projectId) ||
          left.documentId.localeCompare(right.documentId),
      ),
    );
  }

  private publishRetainedLiveDocuments(): void {
    const snapshot = this.retainedSnapshot();
    for (const observer of this.retainedObservers) this.notifyRetainedObserver(observer, snapshot);
  }

  private notifyRetainedObserver(
    observer: (snapshot: readonly RetainedLiveDocumentReference[]) => void,
    snapshot: readonly RetainedLiveDocumentReference[],
  ): void {
    try {
      observer(snapshot);
    } catch {
      // A diagnostic observer cannot interrupt the registry's lease transaction.
    }
  }

  private reconcileRetainedSessions(): void {
    const wanted = new Set<Room>();
    for (const retained of this.retainedByOwner.values())
      for (const lease of retained.values()) {
        const room = this.leasedRoom(lease);
        if (lease.room.kind === "fork") {
          const live = this.find({ kind: "live", documentId: lease.documentId });
          if (live) wanted.add(live);
        }
        wanted.add(room);
      }
    for (const room of wanted) this.open(room);
    for (const room of this.rooms())
      if (room.slot && !wanted.has(room) && !this.isRetained(room)) this.scheduleTeardown(room);
  }

  private deliverTabWrites(session: DocumentSession): void {
    const room = this.roomOf(session);
    if (!room?.slot || this.accountClosing.aborted) return;
    if (session.getSnapshot().status !== "detached" || !this.mustKeepForUnsentEdits(session))
      return;
    this.enter(room.slot, OPEN);
    this.attachSessionTransport(session);
    if (!this.isRetained(room)) this.releaseUnheld(room, room.slot);
  }

  private detachUnwantedTransport(session: DocumentSession): void {
    if (session.getSnapshot().status === "detached" || this.mustKeepForUnsentEdits(session)) return;
    session.detachTransport();
  }

  private enter(slot: Slot, phase: Phase): void {
    if (slot.phase.kind !== "open") slot.phase.stop();
    slot.phase = phase;
  }

  private scheduleTeardown(room: Room): void {
    const slot = room.slot;
    if (slot?.phase.kind !== "open") return;
    const timer = setTimeout(() => {
      slot.phase = OPEN;
      if (!this.isRetained(room)) this.releaseUnheld(room, slot);
    }, SESSION_TEARDOWN_GRACE_MS);
    slot.phase = { kind: "grace", stop: () => clearTimeout(timer) };
  }

  private releaseUnheld(room: Room, slot: Slot): void {
    const { session } = slot;
    if (this.mustKeepForUnsentEdits(session)) this.holdUntilSaved(room, slot);
    else if (session.canDeliverUnsentEdits() && session.history.hasEntries())
      this.keepForUndo(room, slot);
    else this.retire(room);
  }

  private keepForUndo(room: Room, slot: Slot): void {
    const history = slot.session.history;
    const kept = { kind: "kept" as const, changed: ++this.undoClock, stop: () => {} };
    kept.stop = history.subscribe(() => {
      if (history.hasEntries()) kept.changed = ++this.undoClock;
      else this.retire(room);
    });
    this.enter(slot, kept);
    this.detachUnwantedTransport(slot.session);
    const keptRooms = this.rooms().flatMap((each) =>
      each.slot?.phase.kind === "kept" ? [{ room: each, changed: each.slot.phase.changed }] : [],
    );
    if (keptRooms.length <= KEPT_FOR_UNDO_CAP) return;
    const oldest = keptRooms.reduce((least, each) => (each.changed < least.changed ? each : least));
    this.retire(oldest.room);
  }

  private holdUntilSaved(room: Room, slot: Slot): void {
    let capTimer: ReturnType<typeof setTimeout> | undefined;
    const stopClock = () => {
      clearTimeout(capTimer);
      capTimer = undefined;
    };
    const unsubscribe = slot.session.subscribe((snapshot) => {
      if (snapshot.connectionState?.kind !== "connected") return stopClock();
      capTimer ??= setTimeout(() => {
        if (!this.isRetained(room)) this.retire(room);
      }, UNSENT_EDITS_HOLD_MAX_MS);
    });
    this.enter(slot, {
      kind: "holding",
      stop: () => {
        stopClock();
        unsubscribe();
      },
    });
  }

  private mustKeepForUnsentEdits(session: DocumentSession): boolean {
    return session.hasUnsavedEdits() && session.canDeliverUnsentEdits();
  }

  private retire(room: Room): void {
    void this.retireSession(room)
      .then(async (slot) => {
        if (!slot) return;
        (await slot.copy.hold).release();
        if (room.room.kind !== "fork") return;
        const live = this.find({ kind: "live", documentId: room.room.documentId });
        if (live) this.scheduleTeardownIfUnretained(live);
      })
      .catch(() => undefined);
  }

  private settleDrainedRoom(session: DocumentSession): void {
    const room = this.roomOf(session);
    if (room?.slot?.phase.kind !== "holding" || this.mustKeepForUnsentEdits(session)) return;
    this.enter(room.slot, OPEN);
    this.releaseUnheld(room, room.slot);
  }

  private scheduleTeardownIfUnretained(room: Room): void {
    if (room.slot && !this.isRetained(room)) this.scheduleTeardown(room);
  }

  private isRetained(room: Room): boolean {
    const key = loroRoomName(room.room);
    for (const retained of this.retainedByOwner.values()) if (retained.has(key)) return true;
    if (room.room.kind !== "live") return false;
    const forks = this.documents.get(room.room.documentId)?.forks.values() ?? [];
    return [...forks].some((fork) => fork.slot);
  }

  private maybeWarnLiveDocCap(): void {
    const liveCount = this.slots().length;
    if (this.sessionCapWarningEmitted || liveCount <= SESSION_SOFT_CAP) return;
    this.sessionCapWarningEmitted = true;
    console.warn(
      `[document-session-registry] document session count (${liveCount}) exceeds soft cap (${SESSION_SOFT_CAP})`,
    );
  }
}

function withLiveRooms(rooms: readonly DocumentRoom[]): DocumentRoom[] {
  return rooms.flatMap((room): DocumentRoom[] =>
    room.kind === "fork" ? [{ kind: "live", documentId: room.documentId }, room] : [room],
  );
}

function roomsOf(document: DocumentEntry): Room[] {
  return [document.live, ...document.forks.values()];
}

function nextEmit(sessions: readonly DocumentSession[], deadline: number): Promise<void> {
  return new Promise((resolve) => {
    const stops: (() => void)[] = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const stop of stops) stop();
      resolve();
    };
    const timer = setTimeout(finish, Math.max(0, deadline - Date.now()));
    for (const session of sessions) {
      let first = true;
      stops.push(
        session.subscribe(() => {
          if (first) first = false;
          else finish();
        }),
      );
    }
  });
}
