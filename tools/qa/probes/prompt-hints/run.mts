import assert from "node:assert/strict";
import { renderPromptHints } from "../../../../apps/server/server/domains/runtime/loop/model-hints.js";
import { PROMPT_HINT_CATALOG } from "../../../../apps/server/server/domains/runtime/loop/prompt-hint-catalog.js";

const systemPrompt = "You're working on a draft.";
const tools = [
  {
    name: "read",
    type: "function" as const,
    description: "Read one document.",
    inputSchema: { type: "object" as const, properties: {} },
  },
];
const original = structuredClone(tools);
const hinted = renderPromptHints(systemPrompt, tools, ["writer-names", "writer-names"]);
assert.equal(
  hinted.systemPrompt,
  `${systemPrompt}\n\nHints:\n${PROMPT_HINT_CATALOG["writer-names"].text}`,
);
assert.deepEqual(hinted.tools, original);
assert.deepEqual(renderPromptHints(systemPrompt, tools, []), { systemPrompt, tools: original });
console.log(
  "A writer-names hint adds one suffix and does not change the underlying prompt or tool descriptions.",
);
