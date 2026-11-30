import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  AskAnswer,
  JsonObject,
  JsonValue,
  QuestionAnswer,
  QuestionAskPayload,
  ThreadAsk,
  ToolContentPart,
} from "@meridian/contracts/threads";
import { testHook } from "../../../shared/test-hooks.js";
import { askToolResults, threadAsk } from "../../threads/domain/ask.js";
import type {
  ClaimedAsk,
  LiveEventWriter,
  StoredAsk,
  ThreadRepositories,
} from "../../threads/index.js";
import { contentForBlockInput } from "../loop/block-helpers.js";
import type { DeliveryProducer, DeliveryTransaction } from "../loop/delivery/runtime-delivery.js";
import { persistAndAppendEvents } from "../loop/persistence.js";
import { jsonContent } from "../tools/tool-content.js";

export type AskAnswerResult =
  | { ok: true; ask: ThreadAsk }
  | {
      ok: false;
      code: "ask_not_open" | "invalid_answer";
      ask?: ThreadAsk;
      questionIndex?: number;
    };

export type AskRequestOutcome = { kind: "deferred"; askId: string };

export type AskToolResult = {
  content: ToolContentPart[];
  result: JsonValue;
  isError: boolean;
  metadata?: JsonObject;
};

export type AskResolutionPlan = { kind: "resume" } | { kind: "cancel" };

type AskClaim = { kind: "claimed"; ask: StoredAsk } | { kind: "finished"; result: AskAnswerResult };

export interface AskService {
  /**
   * A later ask_user call in the batch that opened this ask adds its questions to it; each call
   * still gets its own answers as its tool result.
   */
  request(input: {
    threadId: ThreadId;
    askingTurnId: TurnId;
    executionId: string;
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
   * A writer message about to be enqueued settles the thread's open ask, so the continuation
   * adopts the message with the tool results. Call it under the thread lock.
   */
  repliedInChat(threadId: ThreadId, producer: DeliveryTransaction): Promise<void>;
  recordCancelled(claimed: ClaimedAsk): Promise<void>;
}

type AskQuestion = QuestionAskPayload["questions"][number];

function fitsQuestion(question: AskQuestion, answer: QuestionAnswer): boolean {
  if (answer.kind === "option") return question.options.some((o) => o.label === answer.label);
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

function resolutionPlan(ask: StoredAsk): AskResolutionPlan {
  if (!ask.resolution) throw new Error("A claimed ask has a resolution");
  return { kind: ask.resolution.kind === "cancelled" ? "cancel" : "resume" };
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
          plan: { kind: "cancel" },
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
    plan: AskResolutionPlan;
    claimLive?: boolean;
  }) {
    const turn = await deps.repos.turns.findById(input.ask.askingTurnId);
    if (
      !turn ||
      turn.threadId !== input.threadId ||
      (turn.status !== "awaiting_answer" && !(input.claimLive && turn.status === "streaming"))
    )
      throw new Error("Live ask is not attached to its active asking turn");
    const blocks = await deps.repos.blocks.listByTurn(turn.id);
    const firstSequence = Math.max(-1, ...blocks.map((candidate) => candidate.sequence)) + 1;
    const results = askToolResults(input.ask).map(({ toolCallId, result }, index) => {
      const shaped: AskToolResult = { content: jsonContent(result), result, isError: false };
      const block = contentForBlockInput({
        turnId: turn.id,
        blockType: "tool_result",
        sequence: firstSequence + index,
        content: { toolCallId, ...shaped },
        status: "complete",
      });
      return { block, toolResult: { type: "tool.result" as const, toolCallId, ...shaped } };
    });
    const completed = {
      ...turn,
      status: input.plan.kind === "resume" ? ("complete" as const) : ("cancelled" as const),
      completedAt: new Date().toISOString(),
    };
    await persistAndAppendEvents(deps, input.threadId, async () => ({
      result: undefined,
      events: [
        ...results.flatMap(({ block, toolResult }) => [
          { type: "block.upserted" as const, block },
          toolResult,
        ]),
        input.plan.kind === "resume"
          ? { type: "turn.completed" as const, turn: completed }
          : { type: "turn.cancelled" as const, turn: completed },
        { type: "ask.updated" as const, ask: threadAsk(input.ask) },
      ],
    }));
  }

  async function continueResolution(producer: DeliveryTransaction, ask: StoredAsk) {
    await producer.enqueue({
      threadId: ask.threadId,
      intent: "control",
      provenance: { kind: "system", source: "ask" },
      body: { kind: "ask_resolved", askId: ask.id },
      idempotencyKey: `ask-resolved:${ask.id}`,
    });
  }

  return {
    async request(input) {
      const call = { toolCallId: input.toolCallId, questions: input.payload.questions.length };
      const live = await deps.repos.asks.findLiveByThread(input.threadId);
      if (live?.askingTurnId === input.askingTurnId && live.status === "pending") {
        const extended = await deps.repos.asks.extendPending({
          id: live.id,
          toolCall: call,
          questions: input.payload.questions,
        });
        if (!extended) throw new Error(`Pending ask disappeared while extending: ${live.id}`);
        return { kind: "deferred", askId: extended.id };
      }
      const ask = await deps.repos.asks.create({
        threadId: input.threadId,
        askingTurnId: input.askingTurnId,
        executionId: input.executionId,
        toolCalls: [call],
        payload: input.payload,
        status: "pending",
        resolution: null,
        submissionId: null,
      });
      await testHook("ask.pending");
      return { kind: "deferred", askId: ask.id };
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
          const plan = resolutionPlan(claimed.ask);
          await writeToolResults({ ask: claimed.ask, threadId: input.threadId, plan });
          if (plan.kind === "resume") await continueResolution(producer, claimed.ask);
          return { ok: true as const, ask: threadAsk(claimed.ask) };
        }),
      );
      if (result.ok) await testHook("ask.answer.afterCommit");
      return result;
    },
    async repliedInChat(threadId, producer) {
      const open = await deps.repos.asks.findOpenByThread(threadId);
      if (!open) return;
      const settled = await deps.repos.asks.resolveOpen({
        id: open.id,
        status: "answered",
        resolution: { kind: "replied" },
        resolvedAt: new Date(),
      });
      if (!settled) return;
      await writeToolResults({ ask: settled, threadId, plan: resolutionPlan(settled) });
      await continueResolution(producer, settled);
    },
    async recordCancelled({ ask, wasLive }) {
      if (wasLive) {
        await writeToolResults({
          ask,
          threadId: ask.threadId,
          plan: { kind: "cancel" },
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
