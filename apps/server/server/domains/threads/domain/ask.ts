import type { JsonObject, ThreadAsk } from "@meridian/contracts/threads";
import type { StoredAsk } from "../ports/ask-repository.js";

export function threadAsk(ask: StoredAsk): ThreadAsk {
  return {
    id: ask.id,
    threadId: ask.threadId,
    turnId: ask.askingTurnId,
    payload: ask.payload,
    status: ask.status,
    resolution: ask.resolution,
    createdAt: ask.createdAt.toISOString(),
    resolvedAt: ask.resolvedAt?.toISOString() ?? null,
  } as ThreadAsk;
}

function questionResult(question: string, answer: AskAnswerEntry): JsonObject {
  switch (answer.kind) {
    case "option":
      return { question, answer: answer.label };
    case "options":
      return answer.text
        ? { question, answer: answer.labels, other: answer.text }
        : { question, answer: answer.labels };
    case "text":
      return { question, answer: answer.text, free_text: true };
    case "skipped":
      return { question, answer: null, skipped: true };
  }
}

type AskAnswerEntry = Extract<
  NonNullable<StoredAsk["resolution"]>,
  { kind: "answers" }
>["answers"][number];

// Each merged ask_user call gets the answers to its own questions as its tool result
export function askToolResults(
  ask: Pick<StoredAsk, "payload" | "resolution" | "toolCalls">,
): { toolCallId: string; result: JsonObject }[] {
  const resolution = ask.resolution;
  if (!resolution) throw new Error("Resolved ask has no resolution");
  if (resolution.kind === "cancelled")
    return ask.toolCalls.map(({ toolCallId }) => ({ toolCallId, result: { cancelled: true } }));
  if (resolution.kind === "replied")
    return ask.toolCalls.map(({ toolCallId }) => ({
      toolCallId,
      result: {
        answered: false,
        note: "The writer did not answer these questions and sent a message instead.",
      },
    }));
  const { questions } = ask.payload;
  let offset = 0;
  return ask.toolCalls.map(({ toolCallId, questions: count }) => {
    const answers = resolution.answers
      .slice(offset, offset + count)
      .map((answer, index) =>
        questionResult((questions[offset + index] as { question: string }).question, answer),
      );
    offset += count;
    return { toolCallId, result: { answers } };
  });
}
