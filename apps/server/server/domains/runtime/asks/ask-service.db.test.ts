import { describe, expect, it } from "vitest";
import { useCommittedThreadDatabase } from "../../../test-support/drizzle-reset.js";
import { seedThreadProject } from "../../../test-support/thread-fixtures.js";
import { createRuntimeHarness } from "../loop/__tests__/runtime-harness.js";
import { createAskService, refusingPermissionExecutor } from "./ask-service.js";

const db = useCommittedThreadDatabase();

async function openQuestion() {
  const { id: projectId, userId } = await seedThreadProject(db);
  const { repos, eventWriter, delivery } = createRuntimeHarness(db);
  const asks = createAskService({
    repos,
    eventWriter,
    delivery,
    permission: refusingPermissionExecutor,
  });
  const thread = await repos.threads.create({
    aiWriteMode: "direct",
    projectId,
    userId,
  });
  const executionId = crypto.randomUUID();
  const turn = await repos.turns.create({
    threadId: thread.id,
    role: "assistant",
    origin: "assistant",
    status: "awaiting_answer",
    executionId,
  });
  const ask = await repos.asks.create({
    threadId: thread.id,
    askingTurnId: turn.id,
    executionId,
    toolCallId: "ask-call",
    kind: "question",
    payload: {
      questions: [
        {
          question: "Choose a path",
          options: [{ label: "Left" }, { label: "Right" }],
          recommended: "Left",
        },
      ],
    },
    permissionCommand: null,
    deadlineAt: new Date(0),
    hardLimitSeconds: 3300,
    status: "open",
    resolution: null,
    submissionId: null,
  });
  return { asks, repos, ask, thread, turn, userId };
}

describe("durable ask claims", () => {
  it("returns the first result for a repeated submission id", async () => {
    const { asks, repos, ask, thread, turn, userId } = await openQuestion();
    const submissionId = crypto.randomUUID();
    const submit = () =>
      asks.answer({
        userId,
        threadId: thread.id,
        askId: ask.id,
        submissionId,
        answer: { kind: "answers", answers: [{ kind: "option", label: "Right" }] },
      });

    const [first, replay] = await Promise.all([submit(), submit()]);

    expect(first).toEqual(replay);
    expect(first).toMatchObject({
      ok: true,
      ask: {
        status: "answered",
        resolution: { kind: "answers", answers: [{ kind: "option", label: "Right" }] },
      },
    });
    expect((await repos.blocks.listByTurn(turn.id)).filter(isAskResult)).toHaveLength(1);
  });
});

function isAskResult(block: { blockType: string }) {
  return block.blockType === "tool_result";
}
