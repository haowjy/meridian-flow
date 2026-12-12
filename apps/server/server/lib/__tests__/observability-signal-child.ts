import { appendFileSync } from "node:fs";
import { createDb } from "@meridian/database";
import type { Gateway, StreamEvent } from "@meridian-flow/runtime/gateway";
import { runtimeScenario } from "../../domains/runtime/loop/__tests__/runtime-harness.js";
import { listLocalConversationTurns } from "../../test-support/thread-repositories.js";
import { getOrBindProcessObservability } from "../observability.js";
import {
  installProcessSignalHandlers,
  registerProcessShutdownCallback,
} from "../process-shutdown.js";

const tracePath = process.argv.at(-1);
if (!tracePath) throw new Error("Missing shutdown trace path");
const record = (event: string) => appendFileSync(tracePath, `${event}\n`);
const keepAlive = setInterval(() => {}, 1_000);

const databaseUrl = process.env.DATABASE_URL;
if (process.env.RUN_DB_TESTS !== "1" || !databaseUrl) throw new Error("Run with pnpm test:db");
const db = createDb(databaseUrl);

let providerStarted!: () => void;
const started = new Promise<void>((resolve) => {
  providerStarted = resolve;
});
const gateway: Gateway = {
  listModels: () => [],
  getDefaultModel: () => "gpt-5.6-luna",
  async *stream(request) {
    request.signal?.addEventListener(
      "abort",
      () => record(`abort:${String(request.signal?.reason)}`),
      { once: true },
    );
    providerStarted();
    yield { type: "text.delta", text: "partial" } satisfies StreamEvent;
    await new Promise<void>((resolve) => {
      if (request.signal?.aborted) resolve();
      else request.signal?.addEventListener("abort", () => resolve(), { once: true });
    });
    await new Promise((resolve) => setImmediate(resolve));
    yield {
      type: "end",
      result: {
        content: [{ type: "text", text: "partial answer" }],
        toolCalls: [],
        finishReason: "end_turn",
        usage: { inputTokens: 10, outputTokens: 10 },
        model: "gpt-5.6-luna",
        provider: "openai",
      },
    } satisfies StreamEvent;
  },
};

const runtime = await runtimeScenario(db, { gateway });
await runtime.send(runtime.thread.id, "A reply interrupted by shutdown");
await runtime.startDrain(runtime.thread.id);
await started;

getOrBindProcessObservability(() => ({
  sink: {
    emit() {},
    emitBatch() {},
    async flush() {
      record("flush");
    },
  },
}));
registerProcessShutdownCallback(async () => {
  record("begin-shutdown");
  runtime.orchestrator.beginShutdown();
  record("drain-start");
  const drained = await runtime.backgroundTasks.drain(5_000);
  const turns = await listLocalConversationTurns(runtime.repos, runtime.thread.id);
  const reply = turns.find((turn) => turn.role === "assistant");
  const responses = reply ? await runtime.repos.modelResponses.listByTurn(reply.id) : [];
  const pending = await runtime.delivery.selectPending(runtime.thread.id);
  const reason =
    reply?.metadata && typeof reply.metadata === "object" && !Array.isArray(reply.metadata)
      ? reply.metadata.reason
      : undefined;
  record(`drain-settled:${drained}`);
  record(`settle-paid-response:${responses.length}`);
  record(`reply-error-shutdown:${reason}:${reply?.error}`);
  record(`acknowledge-adopted-message:${pending.length === 0}`);
  await db.close();
  clearInterval(keepAlive);
});
installProcessSignalHandlers();
process.stdout.write("ready\n");
