import { isConnectedAppChat } from "@meridian/contracts/threads";
import { type EventSink, emitEvent, unknownToEventPayload } from "../../../observability/index.js";
import { type ThreadRepository, TurnStartConflictError } from "../../../threads/index.js";
import type { InboxWaker } from "../ports.js";
import type { TurnRunner } from "./run-session.js";

export function createInboxWaker(
  deps: {
    threads: Pick<ThreadRepository, "findById">;
    runner: Pick<TurnRunner, "startDrain">;
  },
  eventSink: EventSink,
): InboxWaker {
  return {
    async wake(threadId) {
      try {
        const thread = await deps.threads.findById(threadId);
        // A connected-app chat's inbox waits for the client's next MCP call.
        if (!thread || isConnectedAppChat(thread.metadata)) return;
        await deps.runner.startDrain(threadId);
      } catch (error) {
        if (error instanceof TurnStartConflictError) return;
        emitEvent(eventSink, {
          level: "warn",
          source: "runtime.wake",
          name: "wake.failed",
          correlation: { threadId },
          payload: unknownToEventPayload(error),
        });
      }
    },
  };
}
