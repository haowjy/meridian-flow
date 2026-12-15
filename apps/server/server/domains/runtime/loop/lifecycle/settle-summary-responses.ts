import type { ThreadId } from "@meridian/contracts/runtime";
import type { SummaryResponse } from "../../ports/conversation-summarizer.js";
import { type PersistenceDeps, persistAndAppendEvents } from "../persistence.js";

export async function settleSummaryResponses(input: {
  deps: PersistenceDeps;
  threadId: ThreadId;
  rows: readonly SummaryResponse[];
}): Promise<void> {
  if (input.rows.length === 0) return;
  await persistAndAppendEvents(input.deps, input.threadId, async () => ({
    result: undefined,
    events: input.rows.map((response) => ({ type: "model.response_received", response })),
  }));
}
