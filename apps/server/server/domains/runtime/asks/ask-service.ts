import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import {
  type AskAnswer,
  isTerminalTurnStatus,
  type QuestionAnswer,
  type QuestionAskPayload,
  type ThreadAsk,
} from "@meridian/contracts/threads";
import { testHook } from "../../../shared/test-hooks.js";
import type {
  ClaimedAsk,
  LiveEventWriter,
  StoredAsk,
  ThreadRepositories,
} from "../../threads/index.js";
import { isOnActiveLineage, threadAsk } from "../../threads/index.js";
import type { DeliveryProducer, DeliveryTransaction } from "../loop/delivery/runtime-delivery.js";
import { readTurnPayer, type TurnPayer } from "../loop/lifecycle/runner-selection.js";
import { persistAndAppendEvents } from "../loop/persistence.js";
import type { Lease } from "../loop/ports.js";
import { askSettlement, resolveAskReply } from "./ask-settlement.js";

export type AskAnswerResult =
  | { ok: true; ask: ThreadAsk }
  | {
      ok: false;
      code: "ask_not_open" | "invalid_answer";
      ask?: ThreadAsk;
      questionIndex?: number;
    };

export type AskRequestOutcome = { kind: "deferred"; askId: string } | { kind: "cancelled" };

type AskClaim = { kind: "claimed"; ask: StoredAsk } | { kind: "finished"; result: AskAnswerResult };

export interface AskService {
  /**
   * A later ask_user call in the batch that opened this ask adds its questions to it; each call
   * still gets its own answers as its tool result.
   */
  request(input: {
    lease: Lease;
    askingTurnId: TurnId;
    toolCallId: string;
    payload: QuestionAskPayload;
  }): Promise<AskRequestOutcome>;
  answer(input: {
    userId: string;
    threadId: ThreadId;
    askId: string;
    submissionId: string;
    answer: AskAnswer;
  }): Promise<AskAnswerResult>;
  /**
   * The writer message owns the wake. Settle the ask in its enqueue transaction under the thread lock.
   */
  repliedInChat(threadId: ThreadId): Promise<void>;
  recordCancelled(claimed: ClaimedAsk): Promise<void>;
}

type AskQuestion = QuestionAskPayload["questions"][number];

function fitsQuestion(question: AskQuestion, answer: QuestionAnswer): boolean {
  if (answer.kind === "option") return question.options.some((o) => o.label === answer.label);
  if (answer.kind === "options") {
    if (!question.multiSelect || answer.labels.length === 0) return false;
    const valid = new Set(question.options.map((o) => o.label));
    if (new Set(answer.labels).size !== answer.labels.length) return false;
    if (!answer.labels.every((label) => valid.has(label))) return false;
    if (answer.text !== undefined && answer.text.trim() === "") return false;
    return true;
  }
  if (answer.kind === "text") return answer.text.trim() !== "";
  return true;
}

function answerMisfit(ask: StoredAsk, answer: AskAnswer): { questionIndex?: number } | null {
  const { questions } = ask.payload;
  if (answer.answers.length !== questions.length) return {};
  const misfit = answer.answers.findIndex((given, i) => {
    const question = questions[i];
    return !question || !fitsQuestion(question, given);
  });
  return misfit >= 0 ? { questionIndex: misfit } : null;
}

interface ResolveInput {
  askId: string;
  threadId: ThreadId;
  submissionId: string;
  answer: AskAnswer;
}

export function createAskService(deps: {
  repos: ThreadRepositories;
  eventWriter: LiveEventWriter;
  delivery: Pick<DeliveryProducer, "withThreadLock">;
}): AskService {
  async function claim(input: ResolveInput): Promise<AskClaim> {
    const existing = await deps.repos.asks.findById(input.askId);
    if (!existing || existing.threadId !== input.threadId)
      return { kind: "finished", result: { ok: false, code: "ask_not_open" } };
    if (existing.submissionId === input.submissionId && existing.status !== "open")
      return { kind: "finished", result: { ok: true, ask: threadAsk(existing) } };

    if (await deps.repos.threads.findById(input.threadId)) {
      const claimed = await deps.repos.asks.resolveOpen({
        id: input.askId,
        status: "answered",
        resolution: input.answer,
        submissionId: input.submissionId,
        resolvedAt: new Date(),
      });
      if (claimed) return { kind: "claimed", ask: claimed };
    } else {
      const cancelled = await deps.repos.asks.resolveLive({
        id: input.askId,
        status: "cancelled",
        resolution: { kind: "cancelled" },
        resolvedAt: new Date(),
      });
      if (cancelled)
        await writeToolResults({
          ask: cancelled,
          threadId: input.threadId,
          claimLive: true,
        });
    }

    const current = await deps.repos.asks.findById(input.askId);
    if (current?.submissionId === input.submissionId && current.status !== "open")
      return { kind: "finished", result: { ok: true, ask: threadAsk(current) } };
    return {
      kind: "finished",
      result: {
        ok: false,
        code: "ask_not_open",
        ...(current ? { ask: threadAsk(current) } : {}),
      },
    };
  }

  async function writeToolResults(input: {
    ask: StoredAsk;
    threadId: ThreadId;
    claimLive?: boolean;
  }): Promise<TurnPayer | null> {
    const turn = await deps.repos.turns.findById(input.ask.askingTurnId);
    if (
      !turn ||
      turn.threadId !== input.threadId ||
      (turn.status !== "awaiting_answer" && !(input.claimLive && turn.status === "streaming"))
    )
      throw new Error("Live ask is not attached to its active asking turn");
    const { events } = await askSettlement(deps.repos.blocks, turn, input.ask);
    await persistAndAppendEvents(deps, input.threadId, async () => ({ result: undefined, events }));
    return readTurnPayer(turn);
  }

  async function continueResolution(
    producer: DeliveryTransaction,
    ask: StoredAsk,
    payer: TurnPayer | null,
  ) {
    await producer.enqueue({
      threadId: ask.threadId,
      intent: "control",
      provenance: { kind: "system", source: "ask" },
      body: { kind: "ask_resolved", askId: ask.id, ...(payer ? { payer } : {}) },
      idempotencyKey: `ask-resolved:${ask.id}`,
    });
  }

  return {
    async request(input) {
      const threadId = input.lease.threadId;
      const call = { toolCallId: input.toolCallId, questions: input.payload.questions.length };
      const outcome = await deps.delivery.withThreadLock(threadId, async (tx) => {
        const receipt = await tx.lockOwnedLease(input.lease);
        if (!receipt || receipt.cancelRequested) return { kind: "cancelled" as const };
        const thread = await deps.repos.threads.findById(threadId);
        if (!thread || thread.deletedAt) return { kind: "cancelled" as const };
        const turn = await deps.repos.turns.findById(input.askingTurnId);
        if (!turn || turn.threadId !== threadId || isTerminalTurnStatus(turn.status)) {
          return { kind: "cancelled" as const };
        }
        const onActive = await isOnActiveLineage(
          { threads: deps.repos.threads, turns: deps.repos.turns },
          thread,
          input.askingTurnId,
        );
        if (!onActive) return { kind: "cancelled" as const };
        const live = await deps.repos.asks.findLiveByThread(threadId);
        if (live?.askingTurnId === input.askingTurnId && live.status === "pending") {
          const extended = await deps.repos.asks.extendPending({
            id: live.id,
            toolCall: call,
            questions: input.payload.questions,
          });
          if (!extended) throw new Error(`Pending ask disappeared while extending: ${live.id}`);
          return { kind: "deferred" as const, askId: extended.id };
        }
        const ask = await deps.repos.asks.create({
          threadId,
          askingTurnId: input.askingTurnId,
          executionId: input.lease.executionId,
          toolCalls: [call],
          payload: input.payload,
          status: "pending",
          resolution: null,
          submissionId: null,
        });
        return { kind: "deferred" as const, askId: ask.id };
      });
      if (outcome.kind === "deferred") await testHook("ask.pending");
      return outcome;
    },
    async answer(input) {
      const thread = await deps.repos.threads.findById(input.threadId);
      if (!thread || thread.userId !== input.userId) return { ok: false, code: "ask_not_open" };
      const stored = await deps.repos.asks.findById(input.askId);
      if (!stored || stored.threadId !== input.threadId) return { ok: false, code: "ask_not_open" };
      if (stored.submissionId === input.submissionId && stored.status !== "open")
        return { ok: true, ask: threadAsk(stored) };
      const misfit = answerMisfit(stored, input.answer);
      if (misfit)
        return {
          ok: false,
          code: "invalid_answer",
          ask: threadAsk(stored),
          ...(misfit.questionIndex === undefined ? {} : { questionIndex: misfit.questionIndex }),
        };
      const result = await deps.repos.transaction(() =>
        deps.delivery.withThreadLock(input.threadId, async (producer) => {
          const claimed = await claim({
            askId: input.askId,
            threadId: input.threadId,
            submissionId: input.submissionId,
            answer: input.answer,
          });
          if (claimed.kind === "finished") return claimed.result;
          const askingPayer = await writeToolResults({
            ask: claimed.ask,
            threadId: input.threadId,
          });
          await continueResolution(producer, claimed.ask, askingPayer);
          return { ok: true as const, ask: threadAsk(claimed.ask) };
        }),
      );
      if (result.ok) await testHook("ask.answer.afterCommit");
      return result;
    },
    async repliedInChat(threadId) {
      const open = await deps.repos.asks.findOpenByThread(threadId);
      if (!open) return;
      const settled = await resolveAskReply(deps.repos.asks, open);
      if (!settled) return;
      await writeToolResults({ ask: settled, threadId });
    },
    async recordCancelled({ ask, wasLive }) {
      if (wasLive) {
        await writeToolResults({
          ask,
          threadId: ask.threadId,
          claimLive: true,
        });
        return;
      }
      await persistAndAppendEvents(deps, ask.threadId, async () => ({
        result: undefined,
        events: [{ type: "ask.updated" as const, ask: threadAsk(ask) }],
      }));
    },
  };
}
