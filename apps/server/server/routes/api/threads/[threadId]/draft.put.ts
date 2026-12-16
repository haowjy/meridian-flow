import {
  type CommandId,
  isDraftId,
  type ProjectId,
  type ThreadId,
  type WorkId,
} from "@meridian/contracts";
import type { ChatPlacementRequest, SetChatDraftResult } from "@meridian/contracts/drafts";
import { createError, defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import { requireThreadOwner } from "../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { runRouteCommand, splitCommandBody } from "../../../../lib/command-route.js";
import { isUuid } from "../../../../shared/uuid.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const threadId = getRouterParam(event, "threadId") ?? "";
  if (!isUuid(threadId)) throw createError({ statusCode: 400, message: "Invalid thread" });
  const { commandId, body } = splitCommandBody(await readBody(event));
  const selection: ChatPlacementRequest | null =
    typeof body.draftId === "string" && isDraftId(body.draftId)
      ? { draftId: body.draftId }
      : body.workId === null || (typeof body.workId === "string" && isUuid(body.workId))
        ? { workId: body.workId as WorkId | null }
        : null;
  if (!selection) throw createError({ statusCode: 400, message: "Expected a draftId or workId" });
  const thread = await requireThreadOwner(
    { threads: app.threadRepos.threads },
    threadId,
    user.userId,
  );
  return runRouteCommand<SetChatDraftResult>(
    app.commands,
    {
      commandId: commandId as CommandId,
      userId: user.userId,
      projectId: thread.projectId as ProjectId,
      kind: "chat_draft",
      selectors: { threadId: thread.id },
      body,
    },
    async () => {
      const { draftId, workId, aiWriteMode } = await app.threadRepos.threadWorks.setPlacement(
        thread.id,
        thread.projectId,
        selection,
      );
      if (aiWriteMode !== thread.aiWriteMode || "draftId" in selection || workId === null) {
        await app.delivery.withThreadLock(thread.id as ThreadId, (tx) => tx.publishRunState());
      }
      return { status: "done", threadId: thread.id as ThreadId, draftId, workId };
    },
    () => undefined,
  );
});
