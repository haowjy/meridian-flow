import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { threadSnapshotSchema } from "@meridian/contracts/protocol";

const mf = (...args: string[]) => execFileSync("./mf", args, { encoding: "utf8" });
const { threadId } = JSON.parse(mf("thread", "create", "--title", "QA ask", "--json"));
const mock = fileURLToPath(new URL("./mock.json", import.meta.url));
const snapshot = () =>
  threadSnapshotSchema.parse(
    JSON.parse(mf("api", "GET", `/api/threads/${threadId}/snapshot`, "--json")),
  );
const send = spawnSync(
  "./mf",
  [
    "thread",
    "send",
    threadId,
    "Choose a point of view.",
    "--mock",
    `@${mock}`,
    "--timeout",
    "5s",
    "--json",
  ],
  { encoding: "utf8" },
);
if (send.error) throw send.error;
assert.equal(send.status, 6, send.stderr || send.stdout);
const open = snapshot();
assert.equal(open.asks.length, 1);
const [question] = open.asks;
assert.equal(question.status, "open");
assert.ok(open.turns.some((turn) => turn.status === "awaiting_answer"));
const first = JSON.parse(
  mf("thread", "answer", threadId, "--answer", "option:First person", "--json"),
);
assert.equal(first.outcome, "answered");
const repeat = spawnSync(
  "./mf",
  ["thread", "answer", threadId, "--answer", "option:Third person", "--ask", question.id, "--json"],
  { encoding: "utf8" },
);
if (repeat.error) throw repeat.error;
assert.notEqual(repeat.status, 0, repeat.stdout);
const closed = snapshot();
assert.equal(closed.asks.length, 1);
assert.equal(closed.asks[0].id, question.id);
assert.equal(closed.asks[0].status, first.status);
assert.deepEqual(closed.asks[0].resolution, first.resolution);
console.log(
  "An unanswered turn left one open question; a second submission did not change the answer.",
);
