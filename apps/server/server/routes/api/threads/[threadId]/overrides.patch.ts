import type { CommandId, ProjectId } from "@meridian/contracts";
import { serializeTransport, setThreadOverridesRequestSchema } from "@meridian/contracts/protocol";
import type { ThreadOverrides } from "@meridian/contracts/threads";
import { createError, defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import { AgentSelectionError } from "../../../../domains/packages/index.js";
import { selectThreadAgent } from "../../../../domains/runtime/index.js";
import { requireThreadOwner } from "../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { runRouteCommand, splitCommandBody } from "../../../../lib/command-route.js";
import { isUuid } from "../../../../shared/uuid.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const threadId = getRouterParam(event, "threadId") ?? "";
  if (!isUuid(threadId)) {
    throw createError({ statusCode: 400, statusMessage: "Invalid thread overrides" });
  }
  const parsed = setThreadOverridesRequestSchema.safeParse(await readBody(event));
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: "Invalid thread overrides" });
  }
  const { commandId, body } = splitCommandBody(parsed.data);
  const thread = await requireThreadOwner(
    { threads: app.threadRepos.threads },
    threadId,
    user.userId,
  );
  const result = await runRouteCommand<{
    status: "done";
    threadId: string;
    overrides: ThreadOverrides;
  }>(
    app.commands,
    {
      commandId: commandId as CommandId,
      userId: user.userId,
      projectId: thread.projectId as ProjectId,
      kind: "thread_set_overrides",
      selectors: { threadId: thread.id },
      body,
    },
    async () => {
      const locked = await app.threadRepos.threads.lockByIdIncludingDeleted(thread.id);
      if (!locked || locked.deletedAt)
        throw createError({ statusCode: 404, statusMessage: "Thread not found" });
      if (parsed.data.agent) {
        const binding = await selectThreadAgent(app, locked, parsed.data.agent).catch((cause) => {
          if (cause instanceof AgentSelectionError)
            throw createError({ statusCode: 400, statusMessage: cause.message });
          throw cause;
        });
        const replaced = await app.agentRevisions.replaceThreadBinding(
          locked.id,
          binding.revision?.id ?? null,
          binding.configuration,
          {},
        );
        if (!replaced) throw new Error("Thread Agent binding disappeared");
      }
      const updated = await app.threadRepos.threads.setOverrides(thread.id, parsed.data.overrides);
      return { status: "done", threadId: updated.id, overrides: updated.overrides };
    },
    () => undefined,
  );
  await app.projectWakeHub.publish(
    {
      type: "project-chats-hint",
      projectId: thread.projectId as ProjectId,
      threadSetupChanged: thread.id,
    },
    user.userId,
  );
  return serializeTransport({ threadId: result.threadId, overrides: result.overrides });
});
