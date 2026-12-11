import { handoffThreadRequestSchema, serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import {
  handoffThreadAgent,
  type ThreadAgentSwapDeps,
} from "../../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { deriveConversationErrorStatus } from "../../../../../lib/derive-conversation-route-errors.js";
import { requireRequestId } from "../../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event, "spend");
  const threadId = requireRequestId(getRouterParam(event, "threadId"), "threadId");
  const parsed = handoffThreadRequestSchema.safeParse(await readBody(event));
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid handoff request" });
  const body = parsed.data;
  try {
    const result = await handoffThreadAgent(
      {
        handoffBriefs: app.handoffBriefs,
        threads: app.threadRepos.threads as ThreadAgentSwapDeps["threads"],
        threadWorks: app.threadRepos.threadWorks,
        turns: app.threadRepos.turns,
        promptBakes: app.threadRepos.promptBakes,
        blocks: app.threadRepos.blocks,
        mediaInclusions: app.threadRepos.mediaInclusions,
        threadDocuments: app.threadRepos.threadDocuments,
        transaction: app.threadRepos.transaction,
        projects: app.projectRepo,
        works: app.workRepo,
        workContextNotices: app.workContextNotices,
        agentCatalog: app.agentCatalog,
        agentRevisions: app.agentRevisions,
        eventWriter: app.journalWriter,
        effectiveWriteMode: (id) => app.delivery.effectiveWriteMode(id),
      },
      {
        id: body.id,
        ...(body.draftId ? { draftId: body.draftId } : {}),
        originTurnId: body.originTurnId,
        threadId,
        userId: user.userId,
        agentSelection: body.agentSelection,
        overrides: body.overrides,
      },
    );
    if (result.created) {
      await app.projectWakeHub.publish(
        { type: "project-chats-hint", projectId: result.thread.projectId },
        result.thread.visibility === "space" ? undefined : result.thread.userId,
      );
    }
    event.res.status = result.created ? 201 : 200;
    return serializeTransport(result.thread);
  } catch (error) {
    const statusCode = deriveConversationErrorStatus(error);
    if (statusCode !== null && error instanceof Error)
      throw createError({ statusCode, message: error.message });
    throw error;
  }
});
