import { SENTRY_ZERO_PII_DATA_COLLECTION, scrubSentryEvent } from "@meridian/contracts/sentry";
import * as Sentry from "@sentry/react";
import { readOptionalEnvString } from "./env";

declare const __MERIDIAN_RELEASE__: string | undefined;

const DISABLED_BROWSER_INTEGRATIONS = new Set(["Console", "Breadcrumbs"]);

let initialized = false;

export function initBrowserSentry(): void {
  if (typeof window === "undefined" || initialized) return;
  const dsn = readOptionalEnvString(import.meta.env.VITE_SENTRY_DSN);
  if (!dsn) return;

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    release: typeof __MERIDIAN_RELEASE__ === "string" ? __MERIDIAN_RELEASE__ : undefined,
    dataCollection: SENTRY_ZERO_PII_DATA_COLLECTION,
    integrations: (defaults) => [
      ...defaults.filter((integration) => !DISABLED_BROWSER_INTEGRATIONS.has(integration.name)),
      Sentry.breadcrumbsIntegration({ dom: false }),
    ],
    beforeSend: (event) => scrubSentryEvent(event),
  });

  initialized = true;
}

export function captureBrowserException(error: unknown): void {
  if (!initialized) return;
  Sentry.captureException(error);
}
