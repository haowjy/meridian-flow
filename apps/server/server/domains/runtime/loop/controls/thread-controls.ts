import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import {
  type ControlBody,
  type HandBackResponse,
  isTerminalTurnStatus,
  type MessageProvenance,
  type RunState,
  type Turn,
  type WithdrawThreadControlResponse,
} from "@meridian/contracts/threads";
import {
  type AiWriteMode,
  effectiveAiWriteMode,
  settledWriteMode,
} from "@meridian/contracts/works";
import { queuedWriteModeSwitch } from "../lifecycle/next-inbox-work.js";
import type { InboxMessage, MessageDraft } from "../ports.js";
import type { ThreadLock } from "../thread-lock.js";

export class ThreadControlError extends Error {
  constructor(
    readonly statusCode: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export function createThreadControls(deps: {
  withThreadLock: ThreadLock["withThreadLock"];
  findMessage(id: string): Promise<InboxMessage | null>;
  enqueue(draft: MessageDraft): Promise<InboxMessage>;
  enqueueWithoutWake(draft: MessageDraft): Promise<InboxMessage>;
  enqueueSettled(draft: MessageDraft, cancelledIds: readonly string[]): Promise<void>;
  selectPending(threadId: ThreadId): Promise<InboxMessage[]>;
  threadWrite(threadId: ThreadId): Promise<{ aiWriteMode: AiWriteMode; draftId: string | null }>;
  setWorkDefault(threadId: ThreadId, mode: AiWriteMode): Promise<void>;
  findControlTurn(threadId: ThreadId, controlId: string): Promise<Turn | null>;
  findTurn(turnId: TurnId): Promise<Turn | null>;
  createAnchoredCompaction(input: {
    threadId: ThreadId;
    controlId: string;
    targetTurn: Turn;
    instructions?: string;
  }): Promise<{ turn: Turn; handedBack: HandBackResponse["handedBack"] }>;
  cancelQueuedCompaction(threadId: ThreadId, turn: Turn): Promise<void>;
  handedBackForRequest(
    threadId: ThreadId,
    requestId: string,
  ): Promise<HandBackResponse["handedBack"]>;
  answerRunState(threadId: ThreadId): Promise<RunState>;
  acknowledge(threadId: ThreadId, ids: readonly string[]): Promise<void>;
  hasCompletedReply(threadId: ThreadId): Promise<boolean>;
  applyWriteModeIfIdle(threadId: ThreadId): Promise<void>;
}) {
  async function enqueueRow(
    input: { threadId: ThreadId; id: string; control: ControlBody },
    draft: MessageDraft,
    currentMode?: AiWriteMode,
  ): Promise<{ created: boolean; handedBack?: HandBackResponse["handedBack"] }> {
    const existing = await deps.findMessage(input.id);
    if (existing) {
      if (
        existing.threadId !== input.threadId ||
        existing.intent !== "control" ||
        !sameControl(existing.body as ControlBody, input.control)
      )
        throw new ThreadControlError(409, "control_id_conflict");
      const handedBack = await deps.handedBackForRequest(input.threadId, input.id);
      return { created: false, ...(handedBack.length > 0 ? { handedBack } : {}) };
    }
    if (input.control.kind === "compact") {
      if (input.control.editOfTurnId) {
        const target = await deps.findTurn(input.control.editOfTurnId as TurnId);
        if (
          !target ||
          target.threadId !== input.threadId ||
          target.role !== "compaction" ||
          !isTerminalTurnStatus(target.status)
        ) {
          throw new ThreadControlError(400, "invalid_control");
        }
        const { handedBack } = await deps.createAnchoredCompaction({
          threadId: input.threadId,
          controlId: input.id,
          targetTurn: target,
          instructions: input.control.instructions,
        });
        await deps.enqueue(draft);
        return { created: true, ...(handedBack.length > 0 ? { handedBack } : {}) };
      }
      if (!(await deps.hasCompletedReply(input.threadId)))
        throw new ThreadControlError(409, "compact_requires_completed_reply");
      await deps.enqueue(draft);
      return { created: true };
    }
    const queued = queuedWriteModeSwitch(await deps.selectPending(input.threadId));
    const unchanged = queued
      ? queued.body.mode === input.control.mode
      : (currentMode ?? (await deps.threadWrite(input.threadId)).aiWriteMode) ===
        input.control.mode;
    if (queued || unchanged) {
      await deps.enqueueSettled(draft, queued && !unchanged ? [queued.id] : []);
      return { created: true };
    }
    await deps.enqueueWithoutWake(draft);
    return { created: true };
  }
  return {
    async enqueueControl(input: {
      projectId: string;
      threadId: ThreadId;
      provenance: MessageProvenance;
      id: string;
      control: ControlBody;
    }) {
      return deps.withThreadLock(
        input.threadId,
        async () => {
          let control = input.control;
          let currentMode: AiWriteMode | undefined;
          if (control.kind === "write_mode") {
            const write = await deps.threadWrite(input.threadId);
            currentMode = write.aiWriteMode;
            control = {
              kind: "write_mode",
              mode: settledWriteMode(control.mode, write.draftId),
            };
          }
          const draft: MessageDraft = {
            id: input.id,
            threadId: input.threadId,
            intent: "control",
            body: control,
            provenance: input.provenance,
            idempotencyKey: input.id,
          };
          const { created, handedBack } = await enqueueRow(
            { ...input, control },
            draft,
            currentMode,
          );
          if (created && control.kind === "write_mode") {
            if (input.provenance.kind === "writer")
              await deps.setWorkDefault(input.threadId, control.mode);
            await deps.applyWriteModeIfIdle(input.threadId);
          }
          const turn = await deps.findControlTurn(input.threadId, input.id);
          const runState = await deps.answerRunState(input.threadId);
          return {
            created,
            response: {
              id: input.id,
              turnId: turn?.id ?? null,
              runState,
              ...(handedBack && handedBack.length > 0 ? { handedBack } : {}),
            },
          };
        },
        {
          label: "thread.enqueue_control",
          projectId:
            input.control.kind === "write_mode" && input.provenance.kind === "writer"
              ? input.projectId
              : undefined,
        },
      );
    },
    async effectiveWriteMode(threadId: ThreadId) {
      const [queued, write] = await Promise.all([
        deps.selectPending(threadId).then(queuedWriteModeSwitch),
        deps.threadWrite(threadId),
      ]);
      return effectiveAiWriteMode(write.aiWriteMode, queued?.body.mode ?? null, write.draftId);
    },
    withdrawControl: (threadId: ThreadId, controlId: string, projectId: string) =>
      deps.withThreadLock(
        threadId,
        async () => {
          const row = await deps.findMessage(controlId);
          if (row?.threadId !== threadId || row.intent !== "control")
            throw new ThreadControlError(404, "control_not_found");
          let outcome: WithdrawThreadControlResponse["outcome"] = "withdrawn";
          const turn = await deps.findControlTurn(threadId, controlId);
          if (turn) {
            if (
              turn.role === "compaction" &&
              turn.status === "pending" &&
              turn.executionId === null
            ) {
              await deps.cancelQueuedCompaction(threadId, turn);
              if (!row.deliveredAt) await deps.acknowledge(threadId, [controlId]);
            } else {
              outcome = "already_started";
            }
          } else if (!row.deliveredAt) {
            await deps.acknowledge(threadId, [controlId]);
            if (row.body.kind === "write_mode")
              await deps.setWorkDefault(threadId, (await deps.threadWrite(threadId)).aiWriteMode);
          }
          return { outcome, runState: await deps.answerRunState(threadId) };
        },
        {
          label: "thread.withdraw_control",
          projectId,
        },
      ),
  };
}

function sameControl(left: ControlBody, right: ControlBody): boolean {
  if (left.kind === "compact")
    return (
      right.kind === "compact" &&
      left.instructions === right.instructions &&
      (left.editOfTurnId ?? null) === (right.editOfTurnId ?? null)
    );
  return right.kind === "write_mode" && left.mode === right.mode;
}

export type ThreadControls = ReturnType<typeof createThreadControls>;
