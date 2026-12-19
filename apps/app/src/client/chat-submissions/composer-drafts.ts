import { markdownParser, markdownPlainText } from "@meridian/markup";
import { type HandBackCommand, type MessageDoc, prependMessageDoc } from "@meridian/thread-client";
import { browserRecord, isRecord, type StorageSource } from "@/client/storage/browser-record";
import { type UploadWatch, uploads } from "@/core/uploads/upload-store";
import type { ComposerDraftChange, ComposerDraftSnapshot } from "./composer-document";
import {
  canonicalComposerDoc,
  composerDocEnd,
  composerDocHasContent,
  hasUploadReferences,
  parseRestorableComposerDraft,
  referencedUploadIds,
} from "./composer-document";

export type ComposerDraftScope = { kind: "chat" | "new-chat" | "side-new-chat"; id: string };

export type EditTarget =
  | { kind: "message"; turnId: string; preview: string; batchTurnIds?: readonly string[] }
  | { kind: "compaction"; turnId: string; preview: string };

export type StoredEditSession = {
  target: EditTarget;
  draft: ComposerDraftSnapshot;
  loadedRevision: number;
};

const previewParser = markdownParser().freeze();

export function oneLinePreview(text: string): string {
  return markdownPlainText(previewParser.parse(text)).replace(/\s+/g, " ").trim();
}

export type DeletedChatCard = {
  threadId: string;
  title: string | null;
  count: number;
  own?: boolean;
  backInChat?: boolean;
};

export type PendingHandBack = HandBackCommand;

type StoredComposerDraft = (ComposerDraftSnapshot | { doc: null }) & {
  edit?: StoredEditSession;
  received?: string[];
  notices?: DeletedChatCard[];
  handBacks?: PendingHandBack[];
  chatId?: string;
  parked?: ParkedDraft[];
  project?: string;
};

type ParkedDraft = { chatId: string; draft: ComposerDraftSnapshot };

const isParkedDraft = (value: unknown): value is ParkedDraft =>
  isRecord(value) &&
  typeof value.chatId === "string" &&
  parseRestorableComposerDraft(value.draft) !== null;

function parseStoredEditSession(value: unknown): StoredEditSession | null {
  if (!isRecord(value) || !isRecord(value.target)) return null;
  const { kind, turnId, preview } = value.target;
  if (
    (kind !== "message" && kind !== "compaction") ||
    typeof turnId !== "string" ||
    typeof preview !== "string"
  )
    return null;
  const draft = parseRestorableComposerDraft(value.draft);
  if (!draft) return null;
  const loadedRevision =
    typeof value.loadedRevision === "number" && Number.isSafeInteger(value.loadedRevision)
      ? value.loadedRevision
      : draft.revision;
  const rawBatch = value.target.batchTurnIds;
  const batchTurnIds =
    kind === "message" &&
    Array.isArray(rawBatch) &&
    rawBatch.length > 0 &&
    rawBatch.every((id): id is string => typeof id === "string")
      ? rawBatch
      : undefined;
  const target: EditTarget =
    kind === "message"
      ? { kind, turnId, preview, ...(batchTurnIds ? { batchTurnIds } : {}) }
      : { kind, turnId, preview };
  return { target, draft, loadedRevision };
}

export const handBackReceipt = (requestId: string) => `handBack:${requestId}`;

function isPendingHandBack(value: unknown): value is PendingHandBack {
  if (!isRecord(value) || typeof value.requestId !== "string") return false;
  const occurrence = value.occurrence;
  if (
    !isRecord(occurrence) ||
    typeof occurrence.requestId !== "string" ||
    !Number.isSafeInteger(occurrence.attempt) ||
    Number(occurrence.attempt) < 1
  )
    return false;
  if (value.kind === "queue")
    return Array.isArray(value.ids) && value.ids.every((id) => typeof id === "string");
  if (value.kind === "branch") return typeof value.targetTurnId === "string";
  if (value.kind !== "stop") return false;
  const body = value.body;
  return (
    isRecord(body) &&
    body.requestId === value.requestId &&
    typeof body.seenThrough === "number" &&
    (body.seenExecutionId === null || typeof body.seenExecutionId === "string") &&
    Array.isArray(body.mine) &&
    body.mine.every((id) => typeof id === "string")
  );
}

export class ComposerSessionDraft {
  readonly key: string;
  private readonly record: ReturnType<typeof browserRecord<StoredComposerDraft>>;
  private readonly uploadWatch: UploadWatch | null;
  private current: ComposerDraftSnapshot | null;
  private activeEdit: StoredEditSession | null = null;
  private revisionFloor = 0;
  private received = new Set<string>();
  private handBacksPending: PendingHandBack[] = [];
  notices: DeletedChatCard[] = [];
  /**
   * The thread id a New chat will be created with. Uploads attached before Send belong to it, so
   * it is minted here, kept with the draft, and reused by Send. A sent draft mints the next one.
   */
  chatId: string;
  private readonly mintsChat: boolean;
  private parked: ParkedDraft[] = [];
  project: string | null = null;
  setProject = (project: string): void => {
    if (this.mintsChat || this.project === project) return;
    this.project = project;
    this.dirty = true;
    this.flush();
  };
  private chatField(): {
    chatId?: string;
    parked?: ParkedDraft[];
    project?: string;
  } {
    if (!this.mintsChat) return this.project ? { project: this.project } : {};
    return {
      chatId: this.chatId,
      parked: this.parked,
    };
  }

  recoverCreation(
    chatId: string,
    snapshots: ComposerDraftSnapshot[],
    recordIds: string[] = [],
  ): boolean {
    if (!this.mintsChat) return false;
    if (snapshots.every((_, index) => recordIds[index] && this.hasReceived(recordIds[index])))
      return true;
    const recovered = snapshots.some((snapshot) => hasUploadReferences(snapshot.doc));
    const typed = this.typed();
    const park = recovered && typed !== null && hasUploadReferences(typed.doc);
    const before = { current: this.current, chatId: this.chatId, parked: this.parked };
    if (park && typed) {
      this.parked = [...this.parked, { chatId: this.chatId, draft: typed }];
      this.current = null;
    }
    if (recovered) this.chatId = chatId;
    if (this.prependSnapshots(snapshots, recordIds)) return true;
    Object.assign(this, before);
    return false;
  }
  dismissNotice = (threadId: string) => {
    this.notices = this.notices.filter((notice) => notice.threadId !== threadId);
    this.dirty = true;
    this.flush();
    this.publish();
  };
  hasReceived = (recordId: string) => this.received.has(recordId);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private version = 0;
  private external: { seq: number; draft: ComposerDraftSnapshot | null; focus?: boolean } = {
    seq: 0,
    draft: null,
  };
  private editExternal: { seq: number; draft: ComposerDraftSnapshot | null } = {
    seq: 0,
    draft: null,
  };
  private listeners = new Set<() => void>();
  getVersion = () => this.version;
  externalChange = () => this.external;
  editExternalChange = () => this.editExternal;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  prependSnapshots(
    snapshots: ComposerDraftSnapshot[],
    recordIds: string[] = [],
    notice?: DeletedChatCard,
  ): boolean {
    const pending = snapshots.filter(
      (_, index) => !recordIds[index] || !this.hasReceived(recordIds[index]),
    );
    if (!pending.length) return true;
    const edited = this.withReturned(pending);
    const received = new Set([...this.received, ...recordIds]);
    const notices = notice
      ? [...this.notices.filter((item) => item.threadId !== notice.threadId), notice]
      : this.notices;
    return this.commit(edited, { received, notices, handBacks: this.handBacksPending });
  }

  withdraw(threadId: string, before: ComposerDraftSnapshot | null, returned: string[] = []): void {
    this.commit(before, {
      received: this.withoutReceipts(returned),
      notices: this.notices.filter((notice) => notice.threadId !== threadId),
      handBacks: this.handBacksPending,
    });
  }

  keepCopy(threadId: string, returned: string[], backInChat: boolean): void {
    this.commit(this.current, {
      received: this.withoutReceipts(returned),
      notices: this.notices.map((notice) =>
        notice.threadId === threadId ? { ...notice, backInChat } : notice,
      ),
      handBacks: this.handBacksPending,
    });
  }

  private withoutReceipts(returned: string[]): Set<string> {
    return new Set([...this.received].filter((recordId) => !returned.includes(recordId)));
  }

  get handBacks(): readonly PendingHandBack[] {
    return this.handBacksPending;
  }

  hasReceivedHandBack = (requestId: string) => this.received.has(handBackReceipt(requestId));

  recordHandBack(command: PendingHandBack): boolean {
    const held = this.handBacksPending.some((known) => known.requestId === command.requestId);
    return this.commit(this.current, {
      received: this.received,
      notices: this.notices,
      handBacks: held
        ? this.handBacksPending.map((known) =>
            known.requestId === command.requestId ? command : known,
          )
        : [...this.handBacksPending, command],
    });
  }

  dropHandBack(requestId: string): boolean {
    if (!this.handBacksPending.some((known) => known.requestId === requestId)) return true;
    return this.commit(this.current, {
      received: this.received,
      notices: this.notices,
      handBacks: this.handBacksPending.filter((known) => known.requestId !== requestId),
    });
  }

  receiveHandBack(requestId: string, returned: MessageDoc): boolean {
    if (this.hasReceivedHandBack(requestId)) return this.dropHandBack(requestId);
    const edited = this.withReturned([sentWords(returned)]);
    return this.commit(edited, {
      received: new Set([...this.received, handBackReceipt(requestId)]),
      notices: this.notices,
      handBacks: this.handBacksPending.filter((known) => known.requestId !== requestId),
    });
  }

  private nextRevision(minRevision = 0): number {
    this.revisionFloor =
      Math.max(
        this.revisionFloor,
        this.current?.revision ?? 0,
        this.activeEdit?.draft.revision ?? 0,
        minRevision,
      ) + 1;
    return this.revisionFloor;
  }

  private dirtyEditDraft(): ComposerDraftSnapshot | null {
    if (!this.activeEdit) return null;
    if (this.activeEdit.draft.revision === this.activeEdit.loadedRevision) return null;
    return composerDocHasContent(this.activeEdit.draft.doc) ? this.activeEdit.draft : null;
  }

  private openEdit(
    target: EditTarget,
    snapshot: ComposerDraftSnapshot,
    recordId?: string,
  ): boolean {
    // Recovered rejected edits hold unsaved writer changes not present in the transcript,
    // so a mismatched loadedRevision ensures restoreSlots marks them dirty (loadedRevision = 0).
    const loadedRevision = recordId ? -1 : snapshot.revision;
    return this.restoreSlots([], { target, draft: snapshot, loadedRevision }, recordId);
  }

  startEdit(target: EditTarget, snapshot: ComposerDraftSnapshot): boolean {
    return this.openEdit(target, snapshot);
  }

  recoverEdit(
    target: EditTarget | null,
    snapshot: ComposerDraftSnapshot,
    recordId: string,
  ): boolean {
    if (this.hasReceived(recordId)) return true;
    if (target) return this.openEdit(target, snapshot, recordId);
    const rescue = this.dirtyEditDraft();
    const nextNormal = this.withReturned(rescue ? [snapshot, rescue] : [snapshot]);
    return this.commit(nextNormal, {
      received: new Set([...this.received, recordId]),
      notices: this.notices,
      handBacks: this.handBacksPending,
      editSession: null,
    });
  }

  restoreSlots(
    normalSnapshots: readonly ComposerDraftSnapshot[],
    editSession: StoredEditSession | null,
    recordId?: string,
  ): boolean {
    if (normalSnapshots.length === 0 && !editSession) return true;
    const nextEdit = editSession
      ? parseRestorableComposerDraft({
          ...editSession.draft,
          revision: this.nextRevision(editSession.draft.revision),
        })
      : null;
    if (editSession && !nextEdit) return false;
    const rescue = editSession ? this.dirtyEditDraft() : null;
    const toPrepend = rescue ? [...normalSnapshots, rescue] : normalSnapshots;
    const nextNormal = toPrepend.length > 0 ? this.withReturned(toPrepend) : this.current;
    const editDirty = editSession
      ? editSession.draft.revision !== editSession.loadedRevision
      : false;
    return this.commit(nextNormal, {
      received: recordId ? new Set([...this.received, recordId]) : this.received,
      notices: this.notices,
      handBacks: this.handBacksPending,
      ...(editSession && nextEdit
        ? {
            editSession: {
              target: editSession.target,
              draft: nextEdit,
              loadedRevision: editDirty ? 0 : nextEdit.revision,
            },
          }
        : {}),
    });
  }

  exitEdit(options?: { preserveChanges?: boolean }): boolean {
    if (!this.activeEdit) return true;
    const rescue = options?.preserveChanges ? this.dirtyEditDraft() : null;
    const nextNormal = rescue ? this.withReturned([rescue]) : this.current;
    return this.commit(nextNormal, {
      received: this.received,
      notices: this.notices,
      handBacks: this.handBacksPending,
      editSession: null,
    });
  }

  typed(): ComposerDraftSnapshot | null {
    return this.current && composerDocHasContent(this.current.doc) ? this.current : null;
  }

  /** Appends `doc` after anything the writer already typed, validating through the restorable draft parser. */
  appendDoc(doc: MessageDoc, options?: { focus?: boolean }): boolean {
    const typed = this.typed();
    const combined = typed ? prependMessageDoc(typed.doc as MessageDoc, doc) : doc;
    const canonical = canonicalComposerDoc(combined as ComposerDraftSnapshot["doc"]);
    const end = composerDocEnd(canonical);
    const next = parseRestorableComposerDraft({
      revision: this.nextRevision(typed?.revision ?? 0),
      selection: { anchor: end, head: end },
      doc: canonical,
    });
    if (!next) return false;
    return this.commit(next, {
      received: this.received,
      notices: this.notices,
      handBacks: this.handBacksPending,
      ...(options?.focus ? { focus: true } : {}),
    });
  }

  private withReturned(returned: readonly ComposerDraftSnapshot[]): ComposerDraftSnapshot {
    const typed = this.typed();
    const stack = (snapshots: readonly ComposerDraftSnapshot[]) =>
      snapshots.reduceRight<MessageDoc | null>(
        (below, snapshot) => prependMessageDoc(snapshot.doc as MessageDoc, below),
        null,
      ) as ComposerDraftSnapshot["doc"];
    const all = typed ? [...returned, typed] : returned;
    const end = composerDocEnd(stack(returned));
    return {
      revision: this.nextRevision(Math.max(0, ...all.map((snapshot) => snapshot.revision))),
      selection: { anchor: end, head: end },
      doc: canonicalComposerDoc(stack(all)),
    };
  }

  private buildStoredRecord(
    draft: ComposerDraftSnapshot | null,
    edit: StoredEditSession | null,
    received: Set<string>,
    notices: DeletedChatCard[],
    handBacks: PendingHandBack[],
  ): StoredComposerDraft {
    return {
      ...(draft ?? { doc: null }),
      ...(edit ? { edit } : {}),
      received: [...received],
      notices,
      handBacks,
      ...this.chatField(),
    };
  }

  private commit(
    draft: ComposerDraftSnapshot | null,
    next: {
      received: Set<string>;
      notices: DeletedChatCard[];
      handBacks: PendingHandBack[];
      editSession?: StoredEditSession | null;
      focus?: boolean;
    },
  ): boolean {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const nextEdit = next.editSession === undefined ? this.activeEdit : next.editSession;
    const stored = this.buildStoredRecord(
      draft,
      nextEdit,
      next.received,
      next.notices,
      next.handBacks,
    );
    if (!this.record.write(stored)) return false;
    this.notices = next.notices;
    this.received = next.received;
    this.handBacksPending = next.handBacks;
    if (draft !== this.current) {
      this.external = {
        seq: this.external.seq + 1,
        draft,
        ...(next.focus ? { focus: true } : {}),
      };
    }
    if (nextEdit !== this.activeEdit && nextEdit !== null) {
      this.editExternal = {
        seq: this.editExternal.seq + 1,
        draft: nextEdit.draft,
      };
    }
    this.activeEdit = nextEdit;
    this.current = draft;
    this.dirty = false;
    this.uploadWatch?.changed();
    this.publish();
    return true;
  }

  handoffCreated = (chatId: string): void => {
    if (this.chatId === chatId) this.handoff();
  };

  handoffSubmitted = (snapshot: ComposerDraftSnapshot, options?: { isEdit?: boolean }): void => {
    this.revisionFloor = Math.max(this.revisionFloor, snapshot.revision);
    if (options?.isEdit) {
      if (this.activeEdit && this.holdsSnapshot(this.activeEdit.draft, snapshot)) {
        this.exitEdit();
      }
      return;
    }
    if (this.holds(snapshot)) this.clearNormal();
  };

  private holdsSnapshot(
    held: ComposerDraftSnapshot | null,
    snapshot: ComposerDraftSnapshot | null,
  ): boolean {
    if (!held || !snapshot) return false;
    if (held.revision !== snapshot.revision) return false;
    try {
      return (
        JSON.stringify(canonicalComposerDoc(held.doc)) ===
        JSON.stringify(canonicalComposerDoc(snapshot.doc))
      );
    } catch {
      return JSON.stringify(held.doc) === JSON.stringify(snapshot.doc);
    }
  }

  holds(snapshot: ComposerDraftSnapshot | null): boolean {
    return this.holdsSnapshot(this.current, snapshot);
  }

  constructor(accountId: string, scope: ComposerDraftScope, storage: StorageSource = "session") {
    this.key = `meridian:composer-draft:v2:${JSON.stringify([accountId, scope.kind, scope.id])}`;
    this.record = browserRecord<StoredComposerDraft>(
      storage,
      { key: this.key, version: 2, accountId, scope: JSON.stringify([scope.kind, scope.id]) },
      (value) => {
        if (!isRecord(value)) return undefined;
        const received = value.received === undefined ? [] : value.received;
        if (!Array.isArray(received) || !received.every((id) => typeof id === "string"))
          return undefined;
        const handBacks = value.handBacks === undefined ? [] : value.handBacks;
        if (!Array.isArray(handBacks) || !handBacks.every(isPendingHandBack)) return undefined;
        const draft = value.doc === null ? null : parseRestorableComposerDraft(value);
        const edit = value.edit === undefined ? undefined : parseStoredEditSession(value.edit);
        const notices = value.notices ?? [];
        if (
          !Array.isArray(notices) ||
          !notices.every(
            (item) =>
              isRecord(item) &&
              typeof item.threadId === "string" &&
              (item.title === null || typeof item.title === "string") &&
              typeof item.count === "number" &&
              item.count > 0 &&
              (item.own === undefined || typeof item.own === "boolean") &&
              (item.backInChat === undefined || typeof item.backInChat === "boolean"),
          )
        )
          return undefined;
        return value.doc !== null && !draft
          ? undefined
          : {
              ...(draft ?? { doc: null }),
              ...(edit ? { edit } : {}),
              received,
              notices: notices as DeletedChatCard[],
              handBacks,
              ...(typeof value.chatId === "string" ? { chatId: value.chatId } : {}),
              ...(Array.isArray(value.parked)
                ? { parked: value.parked.filter(isParkedDraft) }
                : {}),
              ...(typeof value.project === "string" ? { project: value.project } : {}),
            };
      },
    );
    const saved = this.record.read();
    this.current =
      saved && saved.doc !== null
        ? { revision: saved.revision, doc: saved.doc, selection: saved.selection }
        : null;
    this.activeEdit = saved?.edit ?? null;
    this.revisionFloor = Math.max(
      this.current?.revision ?? 0,
      this.activeEdit?.draft.revision ?? 0,
    );
    this.received = new Set(saved?.received);
    this.notices = saved?.notices ?? [];
    this.handBacksPending = saved?.handBacks ?? [];
    this.mintsChat = scope.kind !== "chat";
    this.chatId = saved?.chatId ?? crypto.randomUUID();
    this.parked = saved?.parked ?? [];
    this.project = saved?.project ?? null;
    this.uploadWatch =
      typeof window === "undefined" ? null : uploads.watch(this.key, () => this.heldUploadIds());
  }

  dispose = (): void => {
    this.uploadWatch?.release();
  };

  get initialDraft(): ComposerDraftSnapshot | null {
    return this.current;
  }

  get editSession(): StoredEditSession | null {
    return this.activeEdit;
  }

  get editDraft(): ComposerDraftSnapshot | null {
    return this.activeEdit?.draft ?? null;
  }

  unsentSnapshots(): ComposerDraftSnapshot[] {
    const snapshots: ComposerDraftSnapshot[] = [];
    const normal = this.typed();
    if (normal) snapshots.push(normal);
    if (this.activeEdit && composerDocHasContent(this.activeEdit.draft.doc)) {
      snapshots.push(this.activeEdit.draft);
    }
    return snapshots;
  }

  private heldUploadIds(): Set<string> {
    const ids = new Set<string>();
    if (this.current) referencedUploadIds(this.current.doc, ids);
    if (this.activeEdit) referencedUploadIds(this.activeEdit.draft.doc, ids);
    for (const entry of this.parked) referencedUploadIds(entry.draft.doc, ids);
    return ids;
  }

  private scheduleFlush(hasContent: boolean): void {
    this.dirty = true;
    if (this.timer !== null) clearTimeout(this.timer);
    if (!hasContent) this.flush();
    else this.timer = setTimeout(this.flush, 250);
  }

  updateDraft = (change: ComposerDraftChange): void => {
    this.revisionFloor = Math.max(this.revisionFloor, change.snapshot.revision);
    this.current = change.snapshot;
    this.uploadWatch?.changed();
    this.scheduleFlush(change.hasContent);
  };

  updateEditDraft = (change: ComposerDraftChange): void => {
    if (!this.activeEdit) return;
    this.revisionFloor = Math.max(this.revisionFloor, change.snapshot.revision);
    this.activeEdit = { ...this.activeEdit, draft: change.snapshot };
    this.uploadWatch?.changed();
    this.scheduleFlush(change.hasContent);
  };

  private clearNormal(): void {
    const next = this.parked.at(-1);
    this.parked = this.parked.slice(0, -1);
    this.current = next ? next.draft : null;
    this.notices = [];
    this.chatId = next ? next.chatId : crypto.randomUUID();
    this.dirty = true;
    this.flush();
    this.uploadWatch?.changed();
    this.publish();
  }

  /** Call only after the submission journal has durably accepted ownership. */
  handoff = (): void => {
    this.activeEdit = null;
    this.clearNormal();
  };

  flush = (): void => {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty) return;
    const draft = this.current;
    const hasNormal = Boolean(draft && composerDocHasContent(draft.doc));
    const stored =
      hasNormal || this.activeEdit || this.received.size || this.handBacksPending.length
        ? this.buildStoredRecord(
            hasNormal ? draft : null,
            this.activeEdit,
            this.received,
            this.notices,
            this.handBacksPending,
          )
        : undefined;
    if (this.record.write(stored)) this.dirty = false;
  };
}

const sentWords = (doc: MessageDoc): ComposerDraftSnapshot => ({
  revision: 0,
  selection: { anchor: 1, head: 1 },
  doc: doc as ComposerDraftSnapshot["doc"],
});

const sessionDrafts = new Map<string, ComposerSessionDraft>();

export function composerSessionDraft(
  accountId: string,
  scope: ComposerDraftScope,
): ComposerSessionDraft {
  if (typeof window === "undefined") return new ComposerSessionDraft(accountId, scope);
  const key = JSON.stringify([accountId, scope.kind, scope.id]);
  let owner = sessionDrafts.get(key);
  if (!owner) {
    owner = new ComposerSessionDraft(accountId, scope);
    sessionDrafts.set(key, owner);
  }
  return owner;
}

export function storedChatDraftIds(accountId: string): string[] {
  const ids = new Set<string>();
  try {
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const key = window.sessionStorage.key(i);
      if (!key?.startsWith("meridian:composer-draft:v2:")) continue;
      const [owner, kind, id] = JSON.parse(key.slice("meridian:composer-draft:v2:".length));
      if (
        owner === accountId &&
        kind === "chat" &&
        typeof id === "string" &&
        composerSessionDraft(accountId, { kind: "chat", id }).unsentSnapshots().length > 0
      )
        ids.add(id);
    }
  } catch {
    /* Unreadable drafts do not authorize deletion. */
  }
  return [...ids];
}
