import { isMainThread } from "node:worker_threads";
import { definePlugin } from "nitro";
import { emitEvent, unknownToEventPayload } from "../domains/observability";
import { getApp } from "../lib/app";
import { validateAuthConfiguration } from "../lib/auth";
import { getDb } from "../lib/db";
import { createEventSinkFromEnv } from "../lib/event-sink-factory";
import { getOrBindProcessObservability } from "../lib/observability";
import { installOutboundHttp1 } from "../lib/outbound-http1";
import { installApiProcessCrashPolicy } from "../lib/process-crash-policy";
import {
  installProcessSignalHandlers,
  isProcessStopping,
  stopProcess,
} from "../lib/process-shutdown";
import { claimSecretsSealingKey, resolveSecretsSealingKey } from "../lib/secrets-sealing-key";
import { captureServerException, flushServerSentry, initServerSentry } from "../lib/sentry";
import { assertApiStartupGuards } from "../lib/startup-guards";
import { installTestHookController } from "../shared/test-hook-controller";

const eventSink = getOrBindProcessObservability(createEventSinkFromEnv).sink;

installOutboundHttp1();
initServerSentry();
installApiProcessCrashPolicy({ eventSink });
installTestHookController();

async function boot() {
  await assertApiStartupGuards();
  if (
    (await claimSecretsSealingKey(getDb(), resolveSecretsSealingKey(process.env))) === "mismatched"
  ) {
    const message =
      "SECRETS_SEALING_KEY does not belong to this database: the stored key check value was written under a different key, so its API keys and MCP tokens would not open. Set the key saved for this database (see docs/deploy/runbook.md).";
    if (process.env.NODE_ENV === "production") throw new Error(message);
    emitEvent(eventSink, {
      level: "warn",
      source: "plugins.startup",
      name: "startup_guard.warning",
      payload: { warning: message },
    });
  }

  await getApp();

  await validateAuthConfiguration();
  if (isProcessStopping()) return;

  emitEvent(eventSink, {
    level: "info",
    source: "plugins.startup",
    name: "startup.complete",
    payload: {
      eventDispatch: "process-local",
    },
  });
}

// Boot runs in the background so health can answer. A failed dev worker stays up after rollback because Nitro would otherwise restart it without limit.
export default definePlugin((nitro) => {
  nitro.hooks.hook("close", async () => {
    await stopProcess();
    await flushServerSentry();
  });
  if (isMainThread) installProcessSignalHandlers();

  void boot().catch(async (error: unknown) => {
    if (isProcessStopping()) return;
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`Server startup failed: ${detail}\n`);
    captureServerException(error);
    try {
      emitEvent(eventSink, {
        level: "error",
        source: "plugins.startup",
        name: "startup.failed",
        payload: unknownToEventPayload(error),
      });
    } finally {
      await stopProcess();
      await flushServerSentry();
      if (isMainThread) process.exit(1);
    }
  });
});
