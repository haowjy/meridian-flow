import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { promptHintsFor } from "../../../../../lib/gateway/registry.js";
import { handleGetTurnContextPreview } from "../../../../../lib/turn-context-preview-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const threadId = getRouterParam(event, "threadId") ?? "";

  return handleGetTurnContextPreview(
    {
      repos: app.threadRepos,
      modelRequestDebug: app.modelRequestDebug,
      agentRevisions: app.agentRevisions,
      agentCatalog: app.agentCatalog,
      toolRegistry: app.toolRegistry,
      toolExecutor: app.toolExecutor,
      workContext: app.workContext,
      gateway: app.gateway,
      liveTestModel: app.liveTestModel,
      connections: app.connections,
      promptHintsFor,
      eventSink: app.eventSink,
    },
    { threadId, userId: user.userId },
  );
});
