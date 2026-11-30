import { sql } from "drizzle-orm";
import { defineEventHandler, type H3Event, setResponseStatus } from "nitro/h3";

import { emitEvent, unknownToEventPayload } from "../domains/observability";
import { getApp } from "../lib/app";
import { getDb } from "../lib/db";
import { getProcessEventSink } from "../lib/observability";

const eventSink = getProcessEventSink();

function notReady(event: H3Event, reason: string, error: unknown) {
  emitEvent(eventSink, {
    level: "error",
    source: "routes.readyz",
    name: "readyz.failed",
    payload: { reason, ...unknownToEventPayload(error) },
  });
  setResponseStatus(event, 503);
  return { status: "error", service: "api", ready: false, reason };
}

export default defineEventHandler(async (event) => {
  try {
    await getApp();
  } catch (error) {
    return notReady(event, "app_init_failed", error);
  }

  try {
    await getDb().execute(sql`SELECT 1`);
  } catch (error) {
    return notReady(event, "database_unavailable", error);
  }

  return { status: "ok", service: "api", ready: true };
});
