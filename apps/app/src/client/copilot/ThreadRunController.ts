import type { SubmittedReference, UserMessageBlock } from "@meridian/contracts/protocol";
import type { HandBackResult } from "@meridian/contracts/threads";
import { isBusy, type ThreadTransport } from "@meridian/thread-client";
import { retryAfterMs } from "@/client/api/http-client";
import {
  appendUserMessage,
  lookupUserMessageAdmission,
  retireUserMessageAdmission,
} from "@/client/api/threads-api";
import { abortable } from "@/client/chat-submissions/lock";
import { threadAvailability } from "@/client/chat-submissions/thread-availability";
import type { ThreadStoreActions } from "@/client/stores";

type AppendUserMessageFn = typeof appendUserMessage;
type LookupAdmissionFn = typeof lookupUserMessageAdmission;
type RetireAdmissionFn = typeof retireUserMessageAdmission;

export type SubmitOptions = {
  signal: AbortSignal;
  optimisticUserTurnId: string;
};

export type SubmissionPayload = {
  submissionId: string;
  text: string;
  blocks: readonly UserMessageBlock[];
  references: readonly SubmittedReference[];
  activatedSkillSlugs: readonly string[];
  editOfTurnId?: string;
};

export type SubmissionOutcome = {
  kind:
    | "accepted"
    | "rejected"
    | "ambiguous"
    | "not-seen"
    | "not-found"
    | "abandoned"
    | "deleted"
    | "project-deleted";
  submissionId: string;
  retryAfterMs?: number;
  handedBack?: HandBackResult["handedBack"];
};

type SessionFence = () => boolean;

function unansweredSubmission(
  error: unknown,
  accountId: string,
  submissionId: string,
): SubmissionOutcome {
  const retryAfter = retryAfterMs(error);
  return {
    kind: threadAvailability(error, accountId) ?? "ambiguous",
    submissionId,
    ...(retryAfter !== null ? { retryAfterMs: retryAfter } : {}),
  };
}

export type ThreadRunControllerOptions = {
  transport: ThreadTransport;
  actions: ThreadStoreActions;
  appendUserMessageFn?: AppendUserMessageFn;
  lookupAdmissionFn?: LookupAdmissionFn;
  retireAdmissionFn?: RetireAdmissionFn;
  accountSignal: AbortSignal;
  accountId: string;
};

export class ThreadRunController {
  private readonly transport: ThreadTransport;
  private readonly actions: ThreadStoreActions;
  private readonly appendUserMessageFn: AppendUserMessageFn;
  private readonly lookupAdmissionFn: LookupAdmissionFn;
  private readonly retireAdmissionFn: RetireAdmissionFn;
  private readonly accountSignal: AbortSignal;
  private readonly accountId: string;
  private disposed = false;
  private activationGeneration = 0;

  private recoverySessions = new Set<object>();

  constructor(options: ThreadRunControllerOptions) {
    this.transport = options.transport;
    this.actions = options.actions;
    this.appendUserMessageFn = options.appendUserMessageFn ?? appendUserMessage;
    this.lookupAdmissionFn = options.lookupAdmissionFn ?? lookupUserMessageAdmission;
    this.retireAdmissionFn = options.retireAdmissionFn ?? retireUserMessageAdmission;
    this.accountSignal = options.accountSignal;
    this.accountId = options.accountId;
  }

  /** Pair provider effect setup with disposal; construction is render-pure. */
  activate(): void {
    if (this.accountSignal.aborted) return;
    this.disposed = false;
    this.activationGeneration += 1;
  }

  recoverSubmission(
    threadId: string,
    payload: SubmissionPayload,
    options: SubmitOptions,
    session: object,
  ): Promise<SubmissionOutcome> {
    return this.dispatch(threadId, payload, options, this.recoveryFence(session));
  }

  private recoveryFence(session: object): SessionFence {
    const ownerGeneration = this.activationGeneration;
    return () =>
      !this.disposed &&
      !this.accountSignal.aborted &&
      this.activationGeneration === ownerGeneration &&
      this.recoverySessions.has(session);
  }

  beginRecoverySession(session: object): void {
    this.recoverySessions.add(session);
  }

  endRecoverySession(session: object): void {
    this.recoverySessions.delete(session);
  }

  private async dispatch(
    threadId: string,
    envelope: SubmissionPayload,
    options: SubmitOptions,
    fence: SessionFence,
  ): Promise<SubmissionOutcome> {
    const outcome = (kind: SubmissionOutcome["kind"]): SubmissionOutcome => ({
      kind,
      submissionId: envelope.submissionId,
    });
    const signal = AbortSignal.any([this.accountSignal, options.signal]);
    const current = () => fence() && !signal.aborted;
    if (!current()) return outcome("abandoned");
    let result: Awaited<ReturnType<AppendUserMessageFn>>;
    try {
      result = await abortable(
        this.appendUserMessageFn({
          data: {
            threadId,
            submissionId: envelope.submissionId,
            blocks: envelope.blocks,
            references: envelope.references,
            activatedSkillSlugs: envelope.activatedSkillSlugs,
            ...(envelope.editOfTurnId ? { editOfTurnId: envelope.editOfTurnId } : {}),
          },
          signal,
        }),
        signal,
      );
    } catch (error) {
      if (!current()) return outcome("abandoned");
      // The POST could have failed before checking this id. Only admission lookup
      // or retirement can attest that the message was rejected.
      return unansweredSubmission(error, this.accountId, envelope.submissionId);
    }
    if (!current()) return outcome("abandoned");
    this.actions.acknowledgeUserTurn(
      threadId,
      options.optimisticUserTurnId,
      result.userTurnId,
      result.snapshotFloorNextSeq,
    );
    this.attachAcceptedRun(threadId, result);
    return {
      ...outcome("accepted"),
      ...(result.handedBack?.length ? { handedBack: result.handedBack } : {}),
    };
  }

  lookupSubmission(
    threadId: string,
    submissionId: string,
    options: SubmitOptions,
    session: object,
  ): Promise<SubmissionOutcome> {
    return this.reconcile(threadId, submissionId, options, "lookup", this.recoveryFence(session));
  }

  retireSubmission(
    threadId: string,
    submissionId: string,
    options: SubmitOptions,
    session: object,
  ): Promise<SubmissionOutcome> {
    return this.reconcile(threadId, submissionId, options, "retire", this.recoveryFence(session));
  }

  private async reconcile(
    threadId: string,
    submissionId: string,
    options: SubmitOptions,
    operation: "lookup" | "retire",
    fence: SessionFence,
  ): Promise<SubmissionOutcome> {
    const outcome = (kind: SubmissionOutcome["kind"]): SubmissionOutcome => ({
      kind,
      submissionId,
    });
    const signal = AbortSignal.any([this.accountSignal, options.signal]);
    const current = () => fence() && !signal.aborted;
    if (!current()) return outcome("abandoned");
    let result: Awaited<ReturnType<LookupAdmissionFn>> | Awaited<ReturnType<RetireAdmissionFn>>;
    try {
      result = await abortable(
        (operation === "retire" ? this.retireAdmissionFn : this.lookupAdmissionFn)({
          threadId,
          submissionId,
          signal,
        }),
        signal,
      );
    } catch (error) {
      if (!current()) return outcome("abandoned");
      return unansweredSubmission(error, this.accountId, submissionId);
    }
    if (!current()) return outcome("abandoned");
    if (result.submissionId !== submissionId) return outcome("ambiguous");
    switch (result.kind) {
      case "accepted":
      case "already-accepted":
        this.actions.acknowledgeUserTurn(
          threadId,
          options.optimisticUserTurnId,
          result.userTurnId,
          result.snapshotFloorNextSeq,
        );
        this.attachAcceptedRun(threadId, result);
        return {
          ...outcome("accepted"),
          ...(result.handedBack?.length ? { handedBack: result.handedBack } : {}),
        };
      case "rejected":
      case "retired":
        return outcome("rejected");
      case "not-seen":
        return outcome("not-seen");
    }
  }

  private attachAcceptedRun(
    threadId: string,
    result: { userTurnId: string; runStateVersion: string | null },
  ): void {
    if (this.disposed || this.accountSignal.aborted) return;
    // Only a Flow reply streams, so this asks as Flow; a connected-app chat has no tail to prune.
    if (!isBusy(this.actions.runState(threadId), "flow"))
      this.actions.pruneStaleAssistantTurns(threadId);
    if (result.runStateVersion !== null)
      this.actions.dispatchRunState(threadId, {
        type: "intent",
        intent: { kind: "message", id: result.userTurnId, answer: result.runStateVersion },
      });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activationGeneration += 1;
    this.recoverySessions.clear();
  }
}
