import type { CommandId } from "@meridian/contracts";
import { CommandIdSchema } from "@meridian/contracts/commands";
import { createError, defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import type { DraftDeleteMoved } from "../../../../../../domains/collab/adapters/drizzle-work-drafts.js";
import { requireAppUser } from "../../../../../../lib/auth-gate.js";
import { draftIdParam, runDraftCommand } from "../../../../../../lib/work-drafts-route.js";

function undoesParam(raw: unknown): CommandId | undefined {
  if (raw === undefined || raw === null) return undefined;
  const parsed = CommandIdSchema.safeParse(raw);
  if (!parsed.success)
    throw createError({ statusCode: 400, message: "undoes must be a command id" });
  return parsed.data as CommandId;
}

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const draftId = draftIdParam(getRouterParam(event, "draftId"));
  const rawBody = await readBody(event);
  const undoes = undoesParam((rawBody as { undoes?: unknown } | null)?.undoes);
  return runDraftCommand(
    app,
    {
      workId: getRouterParam(event, "workId"),
      userId: user.userId,
      kind: "draft_restore",
      rawBody,
      draftId,
    },
    async (work) => {
      if (undoes !== undefined) {
        const prior = await app.commands.lookup({ commandId: undoes, accountId: user.userId });
        const moved =
          prior.kind === "stored" &&
          prior.commandKind === "draft_delete" &&
          prior.outcome.status === "done"
            ? (prior.reversal as DraftDeleteMoved | undefined)
            : undefined;
        if (!moved || moved.draftId !== draftId || !moved.deletedAt) return { draft: null };
        return {
          draft: await app.documentSync.workDrafts.restore({
            projectId: work.projectId,
            workId: work.id,
            draftId,
            undo: moved,
          }),
        };
      }
      return {
        draft: await app.documentSync.workDrafts.restore({
          projectId: work.projectId,
          workId: work.id,
          draftId,
        }),
      };
    },
  );
});
