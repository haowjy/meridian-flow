import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import {
  handleRebindThreadWorkRequest,
  parseRebindThreadWorkRequest,
} from "../../../../lib/thread-work-rebind-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const result = await handleRebindThreadWorkRequest(
    {
      threads: app.threadRepos.threads,
      threadWorks: app.threadRepos.threadWorks,
      works: app.workRepo,
      workContextNotices: app.workContextNotices,
      notices: app.notices,
      transaction: app.threadRepos.transaction,
      publishProjectChatsHint: (projectId) =>
        app.projectWakeHub.publish({ type: "project-chats-hint", projectId }),
    },
    {
      threadId: getRouterParam(event, "threadId") ?? "",
      userId: user.userId,
      body: parseRebindThreadWorkRequest(await readBody(event)),
    },
  );
  return serializeTransport(result);
});
