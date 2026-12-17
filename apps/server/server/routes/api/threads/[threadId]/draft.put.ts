import {
  type CommandId,
  type DraftId,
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

function parseSelection(body: Record<string, unknown>): ChatPlacementRequest | null {
  if ("draftId" in body) {
    const rawDraftId = body.draftId;
    if (rawDraftId !== null && (typeof rawDraftId !== "string" || !isDraftId(rawDraftId))) {
      return null;
    }
    const create = body.create === true ? true : undefined;
    if (body.create !== undefined && body.create !== true) return null;
    const rawWorkId = body.workId;
    if (rawWorkId !== undefined && (typeof rawWorkId !== "string" || !isUuid(rawWorkId))) {
      return null;
    }
    return {
      draftId: rawDraftId as DraftId | null,
      ...(create ? { create } : {}),
      ...(rawWorkId !== undefined ? { workId: rawWorkId as WorkId } : {}),
    };
  }
  if ("workId" in body) {
    if (body.workId === null || (typeof body.workId === "string" && isUuid(body.workId))) {
      return { workId: body.workId as WorkId | null };
    }
  }
  return null;
}

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const threadId = getRouterParam(event, "threadId") ?? "";
  if (!isUuid(threadId)) throw createError({ statusCode: 400, message: "Invalid thread" });
  const { commandId, body } = splitCommandBody(await readBody(event));
  const selection = parseSelection(body);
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
      const result = await app.threadRepos.threadWorks.setPlacement(
        thread.id,
        thread.projectId,
        "draftId" in selection ? { ...selection, userId: user.userId } : selection,
      );
      return {
        status: "done",
        threadId: thread.id as ThreadId,
        workId: result.workId,
        previousWorkId: result.previousWorkId,
        draftId: result.draftId,
        ...(result.draft ? { draft: result.draft } : {}),
      };
    },
    () => undefined,
  );
});
