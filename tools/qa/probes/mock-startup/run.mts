import assert from "node:assert/strict";
import { createGatewayFromEnv } from "../../../../apps/server/server/lib/gateway/create-from-env.js";

const start = (MOCK_MODEL_RESPONSE: string) =>
  createGatewayFromEnv({ MODEL_PROVIDER: "mock", MOCK_MODEL_RESPONSE });

for (const invalid of ["{", '{"toolCalls":[]}', '{"times":2}']) {
  await assert.rejects(start(invalid), /JSON|Unrecognized key/);
}

const { gateway, mockScript, cleanup } = await start(
  '{"lorem":{"words":123},"chunkSize":32,"chunkDelayMs":5}',
);
try {
  assert.ok(mockScript);
  mockScript.enqueue({ match: "Override only this", steps: [{ text: "Override." }] });
  const reply = async (text: string) => {
    const events = gateway.stream({
      messages: [{ role: "user", content: [{ type: "text", text }] }],
      promptCacheRetention: "short",
    });
    for await (const event of events) {
      if (event.type === "error") throw new Error(event.message);
      if (event.type === "end")
        return event.result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    }
    throw new Error("No completed mock reply");
  };
  assert.equal(await reply("Override only this"), "Override.");
  assert.equal((await reply("Use default")).trim().split(/\s+/).length, 123);
  console.log(
    "Invalid defaults stopped mock startup; a scoped reply left the configured fallback intact.",
  );
} finally {
  await cleanup?.();
}
