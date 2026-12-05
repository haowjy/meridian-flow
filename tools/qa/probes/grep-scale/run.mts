import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { mf } from "../stack-cli.mts";

const seed = (fixture: object) =>
  JSON.parse(
    execFileSync("./mf", ["seed", "-", "--json"], {
      input: JSON.stringify(fixture),
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .at(-1) ?? "",
  );

type ToolCall = { name: string; args: Record<string, unknown> };
const callTool = (thread: string, name: string, args: Record<string, unknown>) => {
  const call: ToolCall = { name, args };
  const mock = JSON.stringify([{ toolCalls: [call] }, { text: "Done." }]);
  const started = performance.now();
  const events = mf("thread", "send", thread, "Check the QA passage.", "--mock", mock, "--json")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const event = events.find((item) => item.type === "tool.completed" && item.name === name);
  assert.ok(typeof event?.result === "string", `No result from ${name}`);
  assert.ok(performance.now() - started < 22_000, `${name} exceeded 20s plus CLI overhead`);
  return event.result as string;
};
const search = (thread: string, args: Record<string, unknown>) => callTool(thread, "grep", args);
const path = "manuscript/QA search isolation";
const draftOnly = "Draft-only witness says hello.";
const generated = JSON.parse(
  execFileSync("node", ["tools/mf/fixtures/grep-scale.mjs"], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  }),
);
const project = randomUUID();
mf(
  "api",
  "POST",
  "/api/projects",
  "--data",
  JSON.stringify({
    id: project,
    commandId: randomUUID(),
    title: "QA grep scale",
    template: "book",
  }),
);

try {
  const started = performance.now();
  const {
    threadIds: [threadId, draft, noWork],
    docs,
  } = seed({
    project,
    docs: [
      ...generated.docs,
      {
        uri: path,
        text: "# Heading\n\nAn opening paragraph.\n\nLive witness says hello.",
      },
    ],
    works: ["QA Search"],
    threads: [
      generated.thread,
      {
        title: "Draft grep",
        work: "QA Search",
        writeMode: "draft",
        messages: [
          {
            text: "Draft a change.",
            mock: [
              { toolCalls: [{ name: "read", args: { path } }] },
              {
                toolCalls: [
                  {
                    name: "edit",
                    args: {
                      path,
                      edits: [{ oldText: "Live witness says hello.", newText: draftOnly }],
                    },
                  },
                ],
              },
              { text: "Revised." },
            ],
          },
        ],
      },
      { title: "No Work grep" },
    ],
  });
  assert.equal(docs.length, generated.docs.length + 1);
  console.log(
    `Seeded ${docs.length} documents in ${((performance.now() - started) / 1000).toFixed(2)}s`,
  );

  assert.match(
    search(threadId, { pattern: "Azure Dragon Seal", outputMode: "files_with_matches" }),
    /chapter-007/,
  );
  assert.match(
    search(threadId, { pattern: "Qi Foundation 7", glob: "*chapter-010", outputMode: "content" }),
    /Qi Foundation 7/,
  );

  const query = { path, pattern: "Draft-only witness", outputMode: "content" };
  const read = callTool(draft, "read", { path });
  const inDraft = search(draft, query);
  const label = read.match(/^([0-9]+): Draft-only witness says hello\.$/m)?.[1];
  assert.ok(label, read);
  assert.ok(inDraft.split("\n").includes(`${label}: ${draftOnly}`), inDraft);
  assert.equal(search(draft, { ...query, version: "live" }), "No matches.");
  assert.equal(search(noWork, query), "No matches.");
  console.log(
    "Grep found the scale fixtures, matched read’s paragraph number, and kept the Draft token out of Live and No Work.",
  );
} finally {
  mf("api", "DELETE", `/api/projects/${project}`);
}
