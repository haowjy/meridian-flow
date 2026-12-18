import type { ThreadId } from "@meridian/contracts/runtime";
import { chunks } from "../../../../shared/chunks.js";
import type { InboxReader, InboxWaker, RunClaim } from "../ports.js";

export async function sweepWakes(input: {
  delivery: Pick<InboxReader, "pendingMessageThreads">;
  authority: Pick<RunClaim, "readMany">;
  inboxWaker: InboxWaker;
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
      batch.map((threadId) => (live.has(threadId) ? undefined : input.inboxWaker.wake(threadId))),
    );
  }
  return { cursor: threadIds.at(-1), count: threadIds.length };
}
