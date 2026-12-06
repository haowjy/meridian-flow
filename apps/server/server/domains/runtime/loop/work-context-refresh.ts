import type { ThreadId } from "@meridian/contracts/runtime";
import type { InboxMessage, MessageDraft } from "./ports.js";

export function workContextRefreshPublisher(
  inbox: {
    enqueue(draft: MessageDraft): Promise<InboxMessage>;
  },
  onEnqueued?: () => void,
) {
  return async (threadId: ThreadId, mutationId = crypto.randomUUID()) => {
    // The mutation already holds the project key; taking a thread lock here inverts lock order.
    await inbox.enqueue({
      threadId,
      intent: "notice",
      provenance: { kind: "system", source: "work_context" },
      body: { kind: "work_context_refresh" },
      idempotencyKey: `work-context:${mutationId}`,
    });
    onEnqueued?.();
  };
}
