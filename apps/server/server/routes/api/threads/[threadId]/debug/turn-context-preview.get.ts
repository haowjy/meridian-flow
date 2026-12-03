import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { handleGetTurnContextPreview } from "../../../../../lib/turn-context-preview-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const threadId = getRouterParam(event, "threadId") ?? "";

  return handleGetTurnContextPreview(
    {
      documentView: app.documentView,
      repos: app.threadRepos,
      modelRequestDebug: app.modelRequestDebug,
      agentRevisions: app.agentRevisions,
      agentCatalog: app.agentCatalog,
      toolRegistry: app.toolRegistry,
      toolExecutor: app.toolExecutor,
      workContext: app.workContext,
      listSpaceMounts: app.spaceMounts.list,
      gateway: app.gateway,
      connections: app.connections,
      promptHintsFor: app.promptHintsFor,
      compactionPolicyFor: app.compactionPolicyFor,
      eventSink: app.eventSink,
    },
    { threadId, userId: user.userId },
  );
});
