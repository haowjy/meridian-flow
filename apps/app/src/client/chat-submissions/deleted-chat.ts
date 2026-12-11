import { browserSubmissionLock } from "./adapters/browser-lock";
import type { ComposerDraftSnapshot } from "./composer-document";
import {
  composerDocHasContent,
  plainComposerDoc,
  snapshotComposerDraft,
} from "./composer-document";
import {
  type ComposerDraftScope,
  type ComposerSessionDraft,
  composerSessionDraft,
  type StoredEditSession,
  storedChatDraftIds,
} from "./composer-drafts";
import {
  forgetChatSubmissionOrder,
  getChatSubmissionAccountId,
  getChatSubmissionEpoch,
  readChatSubmissionSnapshot,
  retireChatSubmission,
} from "./index";
import type { SubmissionLock } from "./lock";
import { type ChatSubmission, compareSubmissions } from "./store";
import { probeChatDestination, type ThreadAvailability } from "./thread-availability";

export type DeletedChatSurface = {
  visible(): boolean;
  leave(moved: boolean): void;
};
export type DeletedChatPorts = {
  current(): boolean;
  records(): ChatSubmission[] | null;
  retire(recordId: string): boolean;
  forgetOrder(): void;
  draft(accountId: string, scope: ComposerDraftScope): ComposerSessionDraft;
  surfaces(): DeletedChatSurface[];
  attended(run: () => void): void;
  probe(): Promise<ThreadAvailability | "present" | "unknown">;
  lock: SubmissionLock;
};
type OwnMove = {
  projectId: string;
  before: ComposerDraftSnapshot | null;
  after: ComposerDraftSnapshot | null;
  journalSnapshots: ComposerDraftSnapshot[];
  unmade: ChatSubmission[];
  normal: ComposerDraftSnapshot | null;
  edit: StoredEditSession | null;
};
const ownMoves = new Map<string, OwnMove>();
export function restoreOwnDeletedChatWords(
  accountId: string,
  threadId: string,
  rerecord: (entries: ChatSubmission[]) => Promise<boolean>,
  draft: DeletedChatPorts["draft"] = composerSessionDraft,
): Promise<void> {
  const key = surfaceKey(accountId, threadId);
  const move = ownMoves.get(key);
  if (!move) return Promise.resolve();
  ownMoves.delete(key);
  const target = () => draft(accountId, { kind: "new-chat", id: move.projectId });
  const source = draft(accountId, { kind: "chat", id: threadId });
  const restoreSlots = (normalSnapshots: ComposerDraftSnapshot[]): boolean => {
    const normalBack = normalSnapshots.length === 0 || source.prependSnapshots(normalSnapshots);
    const editBack = !move.edit?.draft || source.startEdit(move.edit.target, move.edit.draft);
    return normalBack && editBack;
  };
  if (!move.unmade.length) {
    const normalSnapshots = [...move.journalSnapshots, ...(move.normal ? [move.normal] : [])];
    if (target().holds(move.after) && restoreSlots(normalSnapshots))
      target().withdraw(threadId, move.before);
    return Promise.resolve();
  }
  const returned = move.unmade.map((entry) => entry.recordId);
  return rerecord(move.unmade).then((back) => {
    if (!back) return;
    const into = target();
    const boxBack = restoreSlots(move.normal ? [move.normal] : []);
    if (boxBack && into.holds(move.after)) into.withdraw(threadId, move.before, returned);
    else into.keepCopy(threadId, returned, boxBack);
  });
}
const surfaces = new Map<string, Set<DeletedChatSurface>>();
const surfaceKey = (accountId: string, threadId: string) => JSON.stringify([accountId, threadId]);
export function registerDeletedChatSurface(
  accountId: string,
  threadId: string,
  surface: DeletedChatSurface,
) {
  const key = surfaceKey(accountId, threadId);
  const entries = surfaces.get(key) ?? new Set();
  surfaces.set(key, entries);
  entries.add(surface);
  return () => {
    entries.delete(surface);
    if (!entries.size) surfaces.delete(key);
  };
}
function browserPorts(accountId: string, threadId: string): DeletedChatPorts {
  const epoch = getChatSubmissionEpoch();
  return {
    current: () => getChatSubmissionAccountId() === accountId && getChatSubmissionEpoch() === epoch,
    records: () => readChatSubmissionSnapshot(accountId),
    retire: (recordId) => retireChatSubmission(accountId, recordId, epoch),
    forgetOrder: () => forgetChatSubmissionOrder(accountId, threadId),
    draft: composerSessionDraft,
    surfaces: () => [...(surfaces.get(surfaceKey(accountId, threadId)) ?? [])],
    attended: (run) => {
      if (document.visibilityState === "visible") return run();
      const onAttended = () => {
        if (document.visibilityState !== "visible" && !document.hasFocus()) return;
        document.removeEventListener("visibilitychange", onAttended);
        window.removeEventListener("focus", onAttended);
        run();
      };
      document.addEventListener("visibilitychange", onAttended);
      window.addEventListener("focus", onAttended);
    },
    probe: () => probeChatDestination(accountId, threadId),
    lock: browserSubmissionLock,
  };
}
export async function cleanDeletedChat(
  accountId: string,
  threadId: string,
  projectId: string | null,
  reason: "deleted" | "project-deleted" | "own-delete",
  ports = browserPorts(accountId, threadId),
  underSubmissionLock = false,
  eligible = () => true,
  title: string | null = null,
): Promise<boolean> {
  const key = surfaceKey(accountId, threadId);
  const own = reason === "own-delete";
  if (own) ownMoves.delete(key);
  const claim = async () => {
    if (!ports.current() || !eligible()) return false;
    const panes = ports.surfaces();
    const source = ports.draft(accountId, { kind: "chat", id: threadId });
    const snapshot = ports.records();
    if (snapshot === null) return false;
    const records = snapshot.filter((entry) => entry.threadId === threadId);
    const project = projectId ?? source.project ?? records.find((e) => e.projectId)?.projectId;
    const unsent = records.filter((entry) => !entry.control).sort(compareSubmissions);
    const journalSnapshots = unsent.map(
      (entry) => entry.draft ?? snapshotComposerDraft(plainComposerDoc(entry.text)),
    );
    const receipts = unsent.map((entry) => entry.recordId);
    const normal =
      source.initialDraft && composerDocHasContent(source.initialDraft.doc)
        ? source.initialDraft
        : null;
    const edit = source.editSnapshot;
    const snapshots = [...journalSnapshots, ...source.unsentSnapshots()];
    let moved = false;
    if (snapshots.length) {
      if (!project) return false;
      const target = ports.draft(accountId, { kind: "new-chat", id: project });
      const before = target.initialDraft;
      moved = target.prependSnapshots(snapshots, receipts, {
        threadId,
        title,
        count: snapshots.length,
        ...(own ? { own: true } : {}),
      });
      if (!moved) return false;
      if (own)
        ownMoves.set(key, {
          projectId: project,
          before,
          after: target.initialDraft,
          journalSnapshots,
          unmade: records.some((entry) => entry.creation) ? records : [],
          normal,
          edit,
        });
    }
    source.handoff();
    for (const entry of records) {
      if (!ports.current() || !ports.retire(entry.recordId)) return false;
    }
    ports.forgetOrder();
    for (const pane of panes) pane.leave(moved);
    return true;
  };
  const claimUnderLock = () =>
    ports.lock.run(accountId, threadId, new AbortController().signal, claim);
  // The caller's lock covers only an immediate claim; a deferred one runs after it was released.
  if (own || ports.surfaces().length) return underSubmissionLock ? claim() : claimUnderLock();
  ports.attended(
    () =>
      void (async () => {
        if (!ports.current() || !eligible()) return;
        if (!ports.surfaces().length) {
          const verdict = await ports.probe();
          if (verdict !== "deleted" && verdict !== "project-deleted") return;
        }
        await claimUnderLock();
      })().catch(reportError),
  );
  return false;
}

export async function sweepDeletedChats(
  threadIds: string[],
  current: () => boolean,
  probe: (
    threadId: string,
    signal: AbortSignal,
  ) => Promise<ThreadAvailability | "present" | "unknown">,
  clean: (threadId: string, reason: "deleted" | "project-deleted") => Promise<void>,
) {
  const pending = [...threadIds];
  await Promise.all(
    Array.from({ length: Math.min(4, pending.length) }, async () => {
      while (current()) {
        const id = pending.shift();
        if (!id) return;
        try {
          const result = await probe(id, AbortSignal.timeout(15_000));
          if (current() && (result === "deleted" || result === "project-deleted"))
            await clean(id, result);
        } catch {
          /* Unknown leaves browser words alone. */
        }
      }
    }),
  );
}
export async function cleanDeletedChatsOnBind(
  accountId: string,
  epoch: number,
  addressed: (id: string) => boolean,
) {
  const current = () =>
    getChatSubmissionAccountId() === accountId && getChatSubmissionEpoch() === epoch;
  if (!current()) return;
  const records = readChatSubmissionSnapshot(accountId);
  if (!records) return;
  const ids = new Set([
    ...records.map((entry) => entry.threadId),
    ...storedChatDraftIds(accountId),
  ]);
  const shown = (id: string) =>
    [...(surfaces.get(surfaceKey(accountId, id)) ?? [])].some((pane) => pane.visible());
  const offScreen = (id: string) => !addressed(id) && !shown(id);
  await sweepDeletedChats(
    [...ids].filter((id) => !shown(id)),
    current,
    (id, signal) =>
      probeChatDestination(
        accountId,
        id,
        records.find((entry) => entry.threadId === id)?.submissionId,
        undefined,
        signal,
      ),
    async (id, reason) => {
      if (reason !== "project-deleted" && !offScreen(id)) return;
      await cleanDeletedChat(
        accountId,
        id,
        null,
        reason,
        undefined,
        false,
        () => current() && (reason === "project-deleted" || offScreen(id)),
      );
    },
  );
}
