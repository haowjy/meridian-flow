import { afterAll, afterEach } from "vitest";
import { createLocalEventSink } from "../domains/observability/index.js";
import { getOrBindProcessObservability } from "../lib/observability.js";
import { drainDetachedWork } from "./drizzle-reset.js";

const attemptLogs = getOrBindProcessObservability(() => ({ sink: createLocalEventSink() })).sink;

afterEach(async () => {
  await drainDetachedWork("finish the DB test case");
  await attemptLogs.flush();
});
afterAll(() => drainDetachedWork("finish the DB test file"));
