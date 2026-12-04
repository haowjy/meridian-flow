import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";

const payload = execFileSync("node", ["tools/mf/fixtures/grep-scale.mjs"], {
  maxBuffer: 20 * 1024 * 1024,
});
const fixture = JSON.parse(payload.toString());
const started = performance.now();
const data = execFileSync("./mf", ["seed", "-", "--json"], {
  input: payload,
  encoding: "utf8",
})
  .trim()
  .split("\n");
const { threadId, docs } = JSON.parse(data.at(-1) ?? "");
assert.equal(docs.length, fixture.docs.length);
assert.ok(threadId);
console.log(
  `Seeded ${docs.length} documents in ${((performance.now() - started) / 1000).toFixed(2)}s`,
);

const search = async (args: Record<string, unknown>, expected: RegExp) => {
  const mock = JSON.stringify([{ toolCalls: [{ name: "grep", args }] }, { text: "Searched." }]);
  const started = performance.now();
  const output = execFileSync(
    "./mf",
    ["thread", "send", threadId, "Search.", "--mock", mock, "--json"],
    {
      encoding: "utf8",
    },
  )
    .trim()
    .split("\n")
    .map((line: string) => JSON.parse(line));
  const result = output.find((event) => event.type === "tool.completed" && event.name === "grep");
  assert.ok(result, JSON.stringify(output));
  assert.match(JSON.stringify(result), expected);
  assert.ok(performance.now() - started < 22_000, "Search exceeded 20s plus 2s for CLI overhead");
};
await search({ pattern: "Azure Dragon Seal", outputMode: "files_with_matches" }, /chapter-007/);
await search(
  { pattern: "Qi Foundation 7", glob: "*chapter-010", outputMode: "content" },
  /Qi Foundation 7/,
);
console.log("Known matches returned through the model's grep tool.");
