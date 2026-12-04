import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { mf, snapshot } from "../stack-cli.mts";

const fixture = JSON.parse(mf("seed", "tools/mf/fixtures/work-with-draft.json", "--json"));
const threadId = fixture.threadIds[2];
const work = fixture.works["QA Other"];
const chapter = `manuscript/QA model mode ${randomUUID().slice(0, 8)}`;
mf("doc", "put", chapter, "--text", "The bell rang.");
const tool = (name: string, args: Record<string, unknown>) => ({ toolCalls: [{ name, args }] });
const edit = (oldText: string, newText: string) =>
  tool("edit", { path: chapter, edits: [{ oldText, newText }] });
const send = (text: string, steps: { toolCalls: unknown[] }[]) =>
  mf(
    "thread",
    "send",
    threadId,
    text,
    "--mock",
    JSON.stringify([...steps, { text: "Done." }]),
    "--json",
  );
send("Switch and revise.", [
  tool("read", { path: chapter }),
  tool("work", { command: "write_mode", mode: "draft" }),
  edit("The bell rang.", "The bell tolled."),
]);
assert.match(
  mf("doc", "read", chapter),
  /The bell tolled\./,
  "the running reply edited the wrong room",
);

assert.equal(snapshot(threadId).thread.effectiveAiWriteMode, "draft");
send("Revise again in Draft.", [
  tool("read", { path: chapter }),
  edit("The bell tolled.", "The bell fell silent."),
]);
assert.match(mf("doc", "read", chapter), /The bell tolled\./);
assert.match(mf("doc", "read", chapter, "--draft", work.draftId), /The bell fell silent\./);
const { threadId: another } = JSON.parse(mf("thread", "create", "--work", work.handle, "--json"));
const fresh = snapshot(another);
assert.equal(
  fresh.thread.effectiveAiWriteMode,
  "direct",
  "the model change leaked into the Work default",
);
console.log(
  "The running reply stayed in Live, its next reply edited Draft, and a new chat kept the Work default.",
);
