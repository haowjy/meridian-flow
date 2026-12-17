import { defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import { requireAppUser } from "../../../../../../lib/auth-gate.js";
import { draftIdParam, runDraftCommand } from "../../../../../../lib/work-drafts-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const draftId = draftIdParam(getRouterParam(event, "draftId"));
  return runDraftCommand(
    app,
    {
      workId: getRouterParam(event, "workId"),
      userId: user.userId,
      kind: "draft_delete",
      rawBody: await readBody(event),
      draftId,
    },
    async (work) => {
      const moved = await app.documentSync.workDrafts.remove({
        projectId: work.projectId,
        workId: work.id,
        draftId,
        userId: user.userId,
      });
      return moved ? { draft: null, reversal: moved } : { draft: null };
    },
  );
});
