import { SENTRY_ZERO_PII_DATA_COLLECTION, scrubSentryEvent } from "@meridian/contracts/sentry";
import * as Sentry from "@sentry/node";
import { env } from "./env.js";
import { RELEASE_ID } from "./release.js";

// Keep process-crash-policy as the single process crash handler, and disable console/locals capture.
const DISABLED_SERVER_INTEGRATIONS = new Set([
  "Console",
  "OnUncaughtException",
  "OnUnhandledRejection",
  "LocalVariables",
  "LocalVariablesAsync",
]);

let initialized = false;

export function initServerSentry(): void {
  if (initialized) return;
  const dsn = env.FLOW_SENTRY_DSN;
  if (!dsn) return;

  const environment = process.env.APP_ENV?.trim() || env.NODE_ENV;

  Sentry.init({
    dsn,
    environment,
    release: RELEASE_ID,
    dataCollection: SENTRY_ZERO_PII_DATA_COLLECTION,
    includeLocalVariables: false,
    enableOpenTelemetrySetup: false,
    enableRuntimeChannelInjection: false,
    integrations: (defaults) =>
      defaults.filter((integration) => !DISABLED_SERVER_INTEGRATIONS.has(integration.name)),
    beforeSend: (event) => scrubSentryEvent(event),
  });

  initialized = true;
}

export function captureServerException(error: unknown): void {
  if (!initialized) return;
  Sentry.captureException(error);
}

export async function flushServerSentry(timeoutMs = 2_000): Promise<boolean> {
  if (!initialized) return true;
  return Sentry.flush(timeoutMs);
}
