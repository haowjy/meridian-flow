import { createError, defineEventHandler, getRouterParam } from "nitro/h3";
import { requireAppUser } from "../../../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const threadId = requireRequestId(getRouterParam(event, "threadId"), "threadId");
  const taskId = getRouterParam(event, "taskId")?.trim();
  if (!taskId) throw createError({ statusCode: 400, message: "missing_task_id" });

  await app.threadRuntime.requireOwnedThread(threadId, user.userId);
  if (!app.sandboxTaskManager) {
    throw createError({ statusCode: 404, message: "sandbox_task_unavailable" });
  }

  const stopped = await app.sandboxTaskManager.stop(taskId, {
    writerId: user.userId,
    threadId,
  });
  if (!stopped) {
    throw createError({ statusCode: 404, message: "sandbox_task_not_found" });
  }

  return { ok: true, status: stopped.status };
});
