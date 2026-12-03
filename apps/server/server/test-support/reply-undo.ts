import type { CommandId, ThreadId, TurnId, UserId } from "@meridian/contracts";
import type { AppServices } from "../lib/app.js";
import { handlePressRequest, selectDraftRouteServices } from "../lib/draft-review-route.js";

export async function pressReply(
  app: AppServices,
  input: { threadId: ThreadId; turnId: TurnId; userId: UserId; commandId: CommandId },
) {
  const thread = await app.threadRepos.threads.findByIdIncludingDeleted(input.threadId);
  if (!thread) throw new Error("Missing fixture thread");
  return handlePressRequest(selectDraftRouteServices(app), {
    projectId: thread.projectId,
    userId: input.userId,
    request: {
      commandId: input.commandId,
      verdict: "undo-reply",
      scope: { kind: "turn", thread: input.threadId, turn: input.turnId },
    },
  });
}
