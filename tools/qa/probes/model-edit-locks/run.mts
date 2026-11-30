import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  insertCall,
  type ModelEditCase,
  runCases,
  seedCase,
  send,
  state,
  waitForAssistantTurn,
} from "../model-edit-harness/harness.mts";

type Harness = Parameters<typeof state>[0];

const reply = { text: "done" };

async function lastTurn(h: Harness, threadId: string) {
  const [turn] = await h.raw<{ id: string }[]>`
    select id from turns where thread_id=${threadId} and role='assistant'
    order by position desc limit 1`;
  if (!turn) throw new Error("the chat has no assistant turn");
  return turn.id;
}

const undoOf = (h: Harness, threadId: string, turnId: string) => ({
  op: "reverse",
  threadId,
  userId: h.ids.user,
  turnId,
  commandId: randomUUID(),
  direction: "undo",
});

const cases: ModelEditCase[] = [
  {
    name: "the writer types into the model's paragraph while its Undo captures the document",
    expected:
      "the Undo runs: the model's words go and the writer's typing, which its capture did not read, stays",
    async run({ h, start }) {
      const { thread, documentId, path } = await seedCase(h, "capture", "direct");
      const child = await start();
      await child.script([{ toolCalls: [insertCall("call-1", path, "Agent paragraph.")] }, reply]);
      await send(child, h, thread);
      await waitForAssistantTurn(h, thread);
      await child.arm("inverse.afterCaptureRead", "hold");
      const undo = child.call(undoOf(h, thread, await lastTurn(h, thread)));
      await child.at("inverse.afterCaptureRead");
      try {
        const batch = await h.writerBatch(documentId, 1, " Writer keeps this.");
        await child.call({
          op: "writer-batch",
          documentId,
          batch: Buffer.from(batch).toString("base64"),
        });
      } finally {
        await child.release("inverse.afterCaptureRead");
      }
      await undo;
      await child.call({ op: "writer-flush", documentId });
      const answer = (await undo) as {
        status: string;
        documents: { status: string }[];
        skips?: { cause: string }[];
      };
      assert.deepEqual((await state(h, thread, documentId)).doc, [
        "Live seed.",
        " Writer keeps this.",
      ]);
      assert.equal(answer.status, "reversed");
    },
  },
];

await runCases("model-edit-locks", cases);
