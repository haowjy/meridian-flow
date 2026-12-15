import type { ThreadId } from "@meridian/contracts/runtime";
import { chunks } from "../../../../shared/chunks.js";
import { type EventSink, emitEvent, unknownToEventPayload } from "../../../observability/index.js";
import { TurnStartConflictError } from "../../../threads/index.js";
import type { InboxReader, RunClaim, RunStarter } from "../ports.js";

export async function sweepWakes(input: {
  delivery: Pick<InboxReader, "pendingMessageThreads">;
  authority: Pick<RunClaim, "readMany">;
  runStarter: RunStarter;
  eventSink: EventSink;
  limit: number;
  afterThreadId?: ThreadId;
}): Promise<{ cursor: ThreadId | undefined; count: number }> {
  let threadIds = await input.delivery.pendingMessageThreads(input.limit, input.afterThreadId);
  if (threadIds.length === 0 && input.afterThreadId) {
    threadIds = await input.delivery.pendingMessageThreads(input.limit);
  }
  const live = await input.authority.readMany(threadIds);
  for (const batch of chunks(threadIds, 4)) {
    await Promise.all(
      batch.map(async (threadId) => {
        if (live.has(threadId)) return;
        try {
          await input.runStarter.start(threadId);
        } catch (error) {
          if (!(error instanceof TurnStartConflictError)) reportFailure(threadId, error);
        }
      }),
    );
  }
  return { cursor: threadIds.at(-1), count: threadIds.length };

  function reportFailure(threadId: ThreadId, error: unknown) {
    emitEvent(input.eventSink, {
      level: "warn",
      source: "runtime.wake",
      name: "wake.failed",
      correlation: { threadId },
      payload: unknownToEventPayload(error),
    });
  }
}
