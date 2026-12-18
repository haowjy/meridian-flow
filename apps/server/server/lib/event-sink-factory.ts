import {
  createLocalEventSink,
  createTeeEventSink,
  type EventQuery,
  type EventSink,
  RecentEventsBuffer,
} from "../domains/observability/index.js";
import { debugPathsEnabled } from "./env.js";

const LOG_RETENTION_DAYS = 14;
const LOG_MAX_BYTES = 128 * 1_024 * 1_024;

export interface EventSinkComposition {
  sink: EventSink;
  eventQuery?: EventQuery;
}

export function createEventSinkFromEnv(): EventSinkComposition {
  const dir = process.env.LOG_DIR || undefined;
  const local = createLocalEventSink({
    dir,
    retentionDays: dir ? LOG_RETENTION_DAYS : undefined,
    maxBytes: dir ? LOG_MAX_BYTES : undefined,
  });
  if (!debugPathsEnabled) {
    return { sink: local };
  }
  const eventQuery = new RecentEventsBuffer();
  return { sink: createTeeEventSink([local, eventQuery]), eventQuery };
}
