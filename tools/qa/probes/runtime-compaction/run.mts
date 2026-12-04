import assert from "node:assert/strict";

import { mf, snapshot } from "../stack-cli.mts";

const { threadId } = JSON.parse(
  mf("thread", "create", "--title", "QA runtime compaction", "--json"),
);
const mock = JSON.stringify([{ text: "Short earlier context." }]);

const send = (message: string, response = mock) =>
  mf("thread", "send", threadId, message, "--mock", response, "--timeout", "40s", "--json");

const messages = () => {
  const { requests } = JSON.parse(mf("thread", "context", threadId, "--view", "raw", "--json"));
  const input = requests.at(-1)?.request.messages;
  assert.ok(Array.isArray(input), "expected a captured model request");
  return input;
};

// Keep each writer message below the OS argument limit.
for (
  let i = 0;
  i < 6 && !snapshot(threadId).turns.some((turn) => turn.role === "compaction");
  i++
) {
  send(`Earlier passage ${i + 1}. ${"A planning sentence. ".repeat(5_500)}`);
}
assert.ok(
  snapshot(threadId).turns.some((turn) => turn.role === "compaction" && turn.status === "complete"),
);
send("Continue the story.");
const prefix = messages();
send("And then?");
const next = messages();
assert.ok(next.length > prefix.length, "the next model request should add a writer turn");
assert.deepEqual(
  next.slice(0, prefix.length),
  prefix,
  "the next model request changed its settled prefix",
);
console.log("A long history compacted and the following two requests retained the same prefix.");
