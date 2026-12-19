import { type FailureEnd, type FailureLog, noFailureLog } from "@meridian/contracts/failures";
import type { HandBackResult } from "@meridian/contracts/threads";
import {
  type CommandFailure,
  logCommandFailure,
  occurrenceKey,
  writerTurnPreview,
} from "@meridian/thread-client";
import type { QueryClient } from "@tanstack/react-query";
import { HttpResponseError } from "@/client/api/http-client";
import { createProjectThread } from "@/client/api/projects-api";
import { getThreadSnapshot } from "@/client/api/threads-api";
import type { ThreadRunController } from "@/client/copilot/ThreadRunController";
import { removeChatRow } from "@/client/query/chat-projections";
import { waitForProjectCreation } from "@/client/query/project-commands";
import { invalidateProjectThreadData } from "@/client/query/project-invalidation";
import { cachedChatTitle } from "@/client/query/project-thread-cache";
import type { ThreadStoreActions } from "@/client/stores";
import { whenDerived } from "@/features/chat/derivation/derive-conversation";
import { browserSubmissionLock } from "./adapters/browser-lock";
import type { ComposerSubmitEnvelope } from "./composer-document";
import { type ComposerDraftScope, composerSessionDraft, oneLinePreview } from "./composer-drafts";
import { cleanDeletedChat } from "./deleted-chat";
import { ChatSubmissionDriver } from "./driver";
import {
  getChatSubmissionEpoch,
  readChatSubmissionSnapshot,
  readChatSubmissions,
  recordChatSubmission,
  retireChatSubmission,
} from "./index";
import { abortable } from "./lock";
import { makeOptimisticThread } from "./optimistic-thread";
import type { SubmissionDelivery, UserTurnRecovery } from "./presentation";
import { type ChatSubmission, compareSubmissions, type NewChatSubmission } from "./store";
import { threadAvailability } from "./thread-availability";

type Row = {
  threadId: string;
  turnId: string;
  fresh: boolean;
  failed?: boolean;
  localFailure?: boolean;
  failure?: CommandFailure;
  busy?: boolean;
  status?: "error";
  attempt?: { session: object; submissionId: string; signal: AbortSignal };
};
type RecoveryState = {
  failure?: CommandFailure;
  waiting?: boolean;
  copyText?: string;
  recordId: string;
  submissionId: string;
  editable?: boolean;
  busy?: boolean;
  moving?: boolean;
};
type ThreadModel = {
  epoch: number;
  rows: Map<string, Row>;
  presentation: Map<string, RecoveryState>;
  delivery?: SubmissionDelivery;
  bindings: Set<ChatSubmissionOwner>;
};
const models = new Map<string, ThreadModel>();
function threadModel(accountId: string, threadId: string): ThreadModel {
  const id = JSON.stringify([accountId, threadId]);
  let model = models.get(id);
  if (!model || model.epoch !== getChatSubmissionEpoch()) {
    model = {
      epoch: getChatSubmissionEpoch(),
      rows: new Map(),
      presentation: new Map(),
      bindings: new Set(),
    };
    models.set(id, model);
  }
  return model;
}
const key = (accountId: string, recordId: string) => `${accountId}:${recordId}`;

function projectRow(accountId: string, entry: NewChatSubmission, actions: ThreadStoreActions): Row {
  const rows = threadModel(accountId, entry.threadId).rows;
  const id = key(accountId, entry.recordId);
  const turn = actions.ensureOptimisticUserTurn(
    entry.threadId,
    entry.recordId,
    entry.blocks,
    entry.editOfTurnId,
  );
  let row = rows.get(id);
  if (!row) {
    row = { threadId: entry.threadId, turnId: turn.id, fresh: false };
    rows.set(id, row);
  }
  return row;
}

export function recordAndProjectSubmission(
  accountId: string,
  entry: NewChatSubmission,
  actions: ThreadStoreActions,
  scope: ComposerDraftScope,
): boolean {
  if (!recordChatSubmission(accountId, entry)) return false;
  if (entry.draft)
    composerSessionDraft(accountId, scope).handoffSubmitted(entry.draft, {
      isEdit: Boolean(entry.editOfTurnId),
    });
  try {
    if (entry.creation && entry.projectId)
      actions.ensureThread(
        makeOptimisticThread({
          id: entry.threadId,
          draftId: entry.creation.draftId,
          projectId: entry.projectId,
          title: entry.creation.title,
          timestamp: entry.createdAt,
          workId: entry.creation.workId,
          overrides: entry.creation.overrides,
          agent: entry.creation.agentSelection
            ? { name: entry.creation.agentName, selection: entry.creation.agentSelection }
            : null,
        }),
      );
    projectRow(accountId, entry, actions).fresh = true;
  } catch (error) {
    reportError(error);
  }
  return true;
}

export function rerecordSubmissions(
  accountId: string,
  entries: ChatSubmission[],
  actions: ThreadStoreActions,
): boolean {
  return [...entries].sort(compareSubmissions).every((entry) =>
    recordAndProjectSubmission(accountId, entry, actions, {
      kind: "chat",
      id: entry.threadId,
    }),
  );
}

type OwnerOptions = {
  failureLog?: FailureLog;
  accountId: string;
  threadId: string;
  projectId: string;
  signal: AbortSignal;
  current(): boolean;
  controller: ThreadRunController;
  actions: ThreadStoreActions;
  queryClient: QueryClient;
  changed(): void;
  focusComposer(): void;
  dissolveChat(): void;
  onHandedBack?(requestId: string, handedBack: HandBackResult["handedBack"]): void;
};

export class ChatSubmissionOwner {
  readonly driver: ChatSubmissionDriver;
  private readonly model: ThreadModel;
  private recovery = new Map<string, UserTurnRecovery>();
  get presentation(): ReadonlyMap<string, UserTurnRecovery> {
    return this.recovery;
  }

  private publishPresentation() {
    this.recovery = new Map(
      [...this.model.presentation].map(([turnId, state]) => [
        turnId,
        {
          busy: state.busy,
          moving: state.moving,
          failure: state.failure,
          waiting: state.waiting,
          copyText: state.copyText,
          ...(state.failure && state.copyText === undefined && !state.moving
            ? { onRetry: () => this.retry(turnId) }
            : {}),
          ...(state.editable ? { onEdit: () => this.edit(turnId) } : {}),
        },
      ]),
    );
    this.options.changed();
  }

  private log(failure: CommandFailure | undefined, end?: FailureEnd, turnId?: string) {
    if (failure)
      logCommandFailure(
        this.options.failureLog ?? noFailureLog,
        failure,
        { threadId: this.options.threadId, ...(turnId ? { turnId } : {}) },
        end,
      );
  }

  retrySubmission(submissionId: string): boolean {
    if (!this.options.current()) return false;
    for (const state of this.model.presentation.values()) {
      if (
        state.submissionId === submissionId &&
        state.failure &&
        state.copyText === undefined &&
        !state.moving
      ) {
        void this.driver.retry(submissionId);
        return true;
      }
    }
    return false;
  }

  private retry(turnId: string) {
    const state = this.model.presentation.get(turnId);
    if (!this.options.current() || !state || state.moving) return;
    void this.driver.retry(state.submissionId);
  }

  private edit(turnId: string) {
    const state = this.model.presentation.get(turnId);
    if (!this.options.current() || !state?.editable || state.busy) return;
    const row = this.model.rows.get(key(this.options.accountId, state.recordId));
    if (!row) return;
    row.busy = true;
    this.rebuild();
    void this.driver.edit(state.submissionId).finally(() => {
      row.busy = false;
      this.rebuild();
    });
  }
  private readonly session = {};
  private destination: "unknown" | "creating" | "created" | "editing" = "unknown";
  private reconciling = false;
  private readonly epoch = getChatSubmissionEpoch();
  constructor(private readonly options: OwnerOptions) {
    const { accountId, threadId, projectId, signal, current, controller, actions, queryClient } =
      options;
    this.model = threadModel(accountId, threadId);
    this.model.bindings.add(this);
    const rows = this.model.rows;
    controller.beginRecoverySession(this.session);
    this.driver = new ChatSubmissionDriver({
      accountId,
      deleted: (_entry, reason) =>
        cleanDeletedChat(
          accountId,
          threadId,
          projectId,
          reason,
          undefined,
          true,
          undefined,
          cachedChatTitle(queryClient, threadId),
        ),
      signal,
      isCurrent: current,
      session: this.session,
      controller,
      lock: browserSubmissionLock,
      journal: {
        entries: () => this.entries(),
        record: (entry) => current() && recordChatSubmission(accountId, entry),
        retire: (id) => current() && retireChatSubmission(accountId, id, this.epoch),
      },
      whenDerived,
      row: (entry) => projectRow(accountId, entry, actions).turnId,
      takeFresh: (id) => {
        const row = rows.get(key(accountId, id));
        const fresh = row?.fresh ?? false;
        if (row) row.fresh = false;
        return fresh;
      },
      create: async (entry, requestSignal) => {
        if (!entry.creation || !entry.projectId) throw new Error("Creation inputs missing");
        await waitForProjectCreation(entry.projectId, requestSignal);
        return createProjectThread(
          entry.projectId,
          {
            id: threadId,
            draftId: entry.creation.draftId,
            title: entry.creation.title,
            workId: entry.creation.workId,
            overrides: entry.creation.overrides,
            agentSelection: entry.creation.agentSelection,
          },
          { signal: requestSignal },
        );
      },
      created: (thread) => {
        this.destination = "created";
        actions.ensureThread(thread);
        void invalidateProjectThreadData(queryClient, projectId);
      },
      status: (entry, status, localFailure) => {
        const failure =
          status === "error"
            ? commandFailure(
                entry,
                localFailure ?? (entry.state === "rejected" ? "refused" : "lost"),
              )
            : undefined;
        const row = projectRow(accountId, entry, actions);
        if (row.failure && (!failure || occurrenceKey(row.failure) !== occurrenceKey(failure)))
          this.log(row.failure, "retried", row.turnId);
        if (failure) this.log(failure, undefined, row.turnId);
        row.status = status === "error" ? status : undefined;
        row.failure = failure;
        row.attempt =
          status === "pending"
            ? { session: this.session, submissionId: entry.submissionId, signal }
            : undefined;
        if (status === "error") {
          row.failed = !this.transferDestination(entry).hasReceived(entry.recordId);
          row.localFailure = !!localFailure;
        } else {
          row.failed = false;
        }
        actions.patchOptimisticTurnStatus(threadId, row.turnId, status);
        this.rebuild();
      },
      delivery: (state) => {
        if (this.model.delivery === state) return;
        this.model.delivery = state;
        this.rebuild();
      },
      finished: (entry) => {
        const row = rows.get(key(accountId, entry.recordId));
        if (row?.attempt?.session === this.session) row.attempt = undefined;
        this.rebuild();
      },
      transferReceived: (entry) => this.transferDestination(entry).hasReceived(entry.recordId),
      handedBack: (submissionId, handedBack) => options.onHandedBack?.(submissionId, handedBack),
      transferForEdit: (entry, cohort) => {
        const dismissCohort = () => {
          for (const record of cohort) {
            const row = rows.get(key(accountId, record.recordId));
            this.log(row?.failure, "dismissed", row?.turnId);
          }
        };
        if (entry.editOfTurnId) {
          if (!entry.draft) return false;
          const target = this.transferDestination(entry);
          const targetTurn = actions.findServerTurn(threadId, entry.editOfTurnId);
          const editTarget =
            targetTurn?.role === "user"
              ? {
                  kind: "message" as const,
                  turnId: targetTurn.id,
                  preview: oneLinePreview(writerTurnPreview(targetTurn)),
                }
              : null;
          if (!target.recoverEdit(editTarget, entry.draft, entry.recordId)) return false;
          dismissCohort();
          return true;
        }
        const messages = cohort;
        const snapshots = messages.flatMap((record) => (record.draft ? [record.draft] : []));
        if (snapshots.length !== messages.length) return false;
        const source = composerSessionDraft(accountId, { kind: "chat", id: threadId });
        const target = this.transferDestination(entry);
        if (entry.creation && !cohort.some((record) => target.hasReceived(record.recordId)))
          snapshots.push(...source.unsentSnapshots());
        const recordIds = messages.map((record) => record.recordId);
        if (
          !(entry.creation
            ? target.recoverCreation(entry.threadId, snapshots, recordIds)
            : target.prependSnapshots(snapshots, recordIds))
        )
          return false;
        dismissCohort();
        if (entry.creation) {
          this.destination = "editing";
          source.handoff();
        }
        return true;
      },
      edited: (entry) => {
        if (entry.creation) {
          removeChatRow(queryClient, projectId, threadId);
          options.dissolveChat();
        } else {
          const openedInline =
            Boolean(entry.editOfTurnId) &&
            composerSessionDraft(accountId, { kind: "chat", id: threadId }).editSession !== null;
          if (!openedInline) {
            requestAnimationFrame(() => {
              if (current()) options.focusComposer();
            });
          }
        }
      },
    });
  }

  private transferDestination(entry: ChatSubmission) {
    return composerSessionDraft(this.options.accountId, {
      kind: entry.creation ? "new-chat" : "chat",
      id: entry.creation ? this.options.projectId : entry.threadId,
    });
  }

  private entries() {
    return this.options.current()
      ? readChatSubmissions(this.options.accountId).filter(
          (entry) => entry.threadId === this.options.threadId,
        )
      : [];
  }

  rebuild = () => {
    const { current, accountId, threadId, actions } = this.options;
    if (!current()) {
      if (this.epoch !== getChatSubmissionEpoch()) this.endAccountFailures();
      return;
    }
    const snapshot = readChatSubmissionSnapshot(accountId);
    if (!snapshot) return;
    const records = snapshot.filter((entry) => entry.threadId === threadId);
    if (this.destination !== "editing") {
      if (records.some((entry) => entry.creation)) this.destination = "creating";
      else if (records.length > 0) this.destination = "created";
    }
    if (!records.length && this.destination === "creating") {
      void this.reconcileDestination();
      return;
    }
    const rows = this.model.rows;
    this.model.presentation = new Map();
    const ids = new Set(records.map((entry) => key(accountId, entry.recordId)));
    let retired = false;
    for (const [id, row] of rows) {
      if (!id.startsWith(`${accountId}:`) || row.threadId !== threadId || ids.has(id)) continue;
      const removedOptimistic = actions.removeOptimisticUserTurn(threadId, row.turnId);
      this.log(row.failure, "resolved", row.turnId);
      rows.delete(id);
      if (removedOptimistic) retired = true;
    }
    for (const entry of records) {
      const row = projectRow(accountId, entry, actions);
      const pending =
        row.attempt &&
        !row.attempt.signal.aborted &&
        row.attempt.submissionId === entry.submissionId;
      if (!pending) row.attempt = undefined;
      const moving = this.transferDestination(entry).hasReceived(entry.recordId);
      const failure = moving || (!pending && (row.status === "error" || row.failed || entry.state));
      const delivery = failure ? undefined : this.model.delivery;
      actions.patchOptimisticTurnStatus(
        threadId,
        row.turnId,
        failure || delivery === "unavailable" ? "error" : "pending",
      );
      if (delivery) {
        this.model.presentation.set(row.turnId, {
          recordId: entry.recordId,
          submissionId: entry.submissionId,
          ...(delivery === "unavailable"
            ? {
                failure: {
                  requestId: entry.submissionId,
                  attempt: 1,
                  kind: "lost",
                  code: "thread_not_found",
                },
                copyText: entry.text,
              }
            : { waiting: true }),
        });
        continue;
      }
      if (!failure) continue;
      const nextFailure = latestFailure(entry, row.failure);
      if (row.failure && occurrenceKey(row.failure) !== occurrenceKey(nextFailure))
        this.log(row.failure, "retried", row.turnId);
      row.failure = nextFailure;
      this.log(nextFailure, undefined, row.turnId);
      if (moving) this.log(nextFailure, "dismissed", row.turnId);
      this.model.presentation.set(row.turnId, {
        recordId: entry.recordId,
        submissionId: entry.submissionId,
        failure: latestFailure(entry, row.failure),
        moving,
        busy: moving || row.busy,
        editable: !moving && entry.state === "rejected" && !!entry.draft && !row.localFailure,
      });
    }
    if (retired) actions.invalidateThreadSnapshot(threadId);
    for (const binding of this.model.bindings)
      if (binding.options.current()) binding.publishPresentation();
  };

  private async reconcileDestination() {
    if (this.reconciling) return;
    this.reconciling = true;
    const { accountId, threadId, projectId, signal, current, actions, queryClient } = this.options;
    const timeout = AbortSignal.timeout(15_000);
    const requestSignal = AbortSignal.any([signal, timeout]);
    const destination = this.destination;
    try {
      let snapshot: Awaited<ReturnType<typeof getThreadSnapshot>> | undefined;
      let missing = false;
      try {
        snapshot = await abortable(
          getThreadSnapshot({ data: { threadId }, signal: requestSignal }),
          requestSignal,
        );
      } catch (error) {
        if (!current()) return;
        const availability = threadAvailability(error, accountId);
        if (availability === "deleted" || availability === "project-deleted") {
          await cleanDeletedChat(
            accountId,
            threadId,
            projectId,
            availability,
            undefined,
            false,
            undefined,
            cachedChatTitle(queryClient, threadId),
          );
          return;
        }
        if (!(error instanceof HttpResponseError && error.status === 404)) return;
        missing = true;
      }
      if (!current()) return;
      if (!missing) {
        if (!snapshot) throw new Error("Thread snapshot response is empty");
        const thread = snapshot.thread;
        actions.ensureThread(thread);
        this.destination = "created";
        this.rebuild();
        return;
      }
      // A newer addressed intent may have arrived while confirmation was in flight.
      const records = readChatSubmissionSnapshot(accountId);
      if (!records || records.some((entry) => entry.threadId === threadId)) return;
      const source = composerSessionDraft(accountId, { kind: "chat", id: threadId });
      const target = composerSessionDraft(accountId, { kind: "new-chat", id: projectId });
      const unsent = source.unsentSnapshots();
      if (unsent.length && !target.recoverCreation(threadId, unsent)) return;
      source.handoff();
      this.destination = "editing";
      this.rebuild();
      removeChatRow(queryClient, projectId, threadId);
      this.options.dissolveChat();
    } catch (error) {
      this.destination = destination;
      reportError(error);
    } finally {
      this.reconciling = false;
    }
  }

  submit = async (
    envelope: ComposerSubmitEnvelope,
    options?: { editOfTurnId?: string },
  ): Promise<boolean> => {
    const { accountId, threadId, projectId, actions, current } = this.options;
    if (!current()) return false;
    const creation = this.entries().find((entry) => entry.creation)?.creation;
    const entry: NewChatSubmission = {
      recordId: envelope.submissionId,
      submissionId: envelope.submissionId,
      threadId,
      projectId,
      createdAt: new Date().toISOString(),
      text: envelope.text,
      blocks: [...envelope.blocks],
      references: [...envelope.references],
      activatedSkillSlugs: [...envelope.activatedSkillSlugs],
      ...(options?.editOfTurnId ? { editOfTurnId: options.editOfTurnId } : {}),
      draft: envelope.draft,
      creation,
    };
    if (!recordAndProjectSubmission(accountId, entry, actions, { kind: "chat", id: threadId }))
      return false;
    void this.driver.drive(threadId);
    return true;
  };

  private endAccountFailures() {
    for (const row of this.model.rows.values()) this.log(row.failure, "moot", row.turnId);
  }

  dispose() {
    if (this.epoch !== getChatSubmissionEpoch()) this.endAccountFailures();
    this.options.controller.endRecoverySession(this.session);
    this.model.bindings.delete(this);
    for (const row of this.model.rows.values())
      if (row.attempt?.session === this.session) row.attempt = undefined;
    const binding = [...this.model.bindings].find((owner) => owner.options.current());
    binding?.rebuild();
  }
}

export function retryChatSubmission(
  accountId: string,
  threadId: string,
  submissionId: string,
): void {
  const model = models.get(JSON.stringify([accountId, threadId]));
  if (!model || model.epoch !== getChatSubmissionEpoch()) return;
  for (const binding of model.bindings) {
    if (binding.retrySubmission(submissionId)) return;
  }
}

function commandFailure(entry: ChatSubmission, kind: CommandFailure["kind"]): CommandFailure {
  return {
    ...(entry.occurrence ?? { requestId: entry.submissionId, attempt: 1 }),
    submissionId: entry.submissionId,
    kind,
  };
}

function latestFailure(entry: ChatSubmission, local?: CommandFailure): CommandFailure {
  return local && (entry.state !== "rejected" || local.attempt >= (entry.occurrence?.attempt ?? 0))
    ? local
    : commandFailure(entry, entry.state === "rejected" ? "refused" : "lost");
}
