import { type DraftId, noteLinksQuery } from "@meridian/contracts";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import { createError, defineEventHandler, getQuery } from "nitro/h3";
import { requireAppUser } from "../../../../../../lib/auth-gate.js";
import { sharingId } from "../../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const query = noteLinksQuery.safeParse(getQuery(event));
  if (!query.success) throw createError({ statusCode: 400, message: "Invalid notes query" });
  const found = await app.noteLinks.chapterLink({
    userId: user.userId,
    projectId: sharingId(event, "projectId") as ProjectId,
    draftId: query.data.draftId as DraftId | undefined,
    noteId: sharingId(event, "noteId") as DocumentId,
  });
  if (!found) throw createError({ statusCode: 404, message: "Note not found" });
  return found;
});
