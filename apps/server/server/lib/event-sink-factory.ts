import {
  createLocalEventSink,
  createTeeEventSink,
  type EventQuery,
  type EventSink,
  RecentEventsBuffer,
} from "../domains/observability/index.js";
import { debugPathsEnabled } from "./env.js";

export interface EventSinkComposition {
  sink: EventSink;
  eventQuery?: EventQuery;
}

export function createEventSinkFromEnv(): EventSinkComposition {
  const local = createLocalEventSink({ dir: process.env.LOG_DIR || undefined, retentionDays: 14 });
  if (!debugPathsEnabled) {
    return { sink: local };
  }
  const eventQuery = new RecentEventsBuffer();
  return { sink: createTeeEventSink([local, eventQuery]), eventQuery };
}
