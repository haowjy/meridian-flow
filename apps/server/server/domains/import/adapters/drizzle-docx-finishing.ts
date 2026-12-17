import type { ProjectId, UserId, WorkId } from "@meridian/contracts";
import type { Database } from "@meridian/database";
import { documentForks, works } from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import { resolveOrCreateWorkDraft } from "../../../shared/chat-drafts.js";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import type { CollabDomain } from "../../collab/index.js";
import type { Comments } from "../../comments/index.js";
import type { WorkProjectionMutation } from "../../projects/index.js";
import type { DocxImportFinishingPort } from "../domain/organize/organizer.js";

export function createDrizzleDocxImportFinishing(deps: {
  db: Database;
  documents: CollabDomain;
  pendingDraft: Pick<WorkProjectionMutation, "mutate" | "liveChangedUnder">;
  comments: Pick<Comments, "importDocxComments" | "anchorCommentsInDraft">;
}): DocxImportFinishingPort {
  const { db } = deps;
  return {
    async resolveActiveWorkDraft(projectId: string, workId: WorkId) {
      return runInDrizzleTransaction(
        db,
        {
          label: "import.resolve_work_draft",
          writeKeys: { projects: [projectId] },
          retryMissingWriteKeys: true,
        },
        async () => {
          const tx = currentDrizzleDb(db);
          const [work] = await tx
            .select({ id: works.id, createdByUserId: works.createdByUserId })
            .from(works)
            .where(
              and(
                eq(works.id, workId),
                eq(works.projectId, projectId as ProjectId),
                eq(works.isNoWork, false),
                isNull(works.archivedAt),
                isNull(works.deletedAt),
              ),
            )
            .limit(1);
          if (!work) return null;
          const draftId = await resolveOrCreateWorkDraft(db, {
            workId: work.id,
            projectId,
            userId: work.createdByUserId,
            notify: deps.pendingDraft,
          });
          return draftId ? { workId: work.id, draftId } : null;
        },
      );
    },

    importDocxComments: (input) => deps.comments.importDocxComments(input),

    async writeTrackedChangesDraft(input) {
      await runInDrizzleTransaction(
        db,
        {
          label: "import.docx_tracked_changes_draft",
          writeKeys: { projects: [input.projectId] },
          retryMissingWriteKeys: true,
        },
        async () => {
          const tx = currentDrizzleDb(db);
          const [existingFork] = await tx
            .select({ documentId: documentForks.documentId })
            .from(documentForks)
            .where(
              and(
                eq(documentForks.draftId, input.draftId),
                eq(documentForks.documentId, input.documentId),
              ),
            )
            .limit(1);
          if (existingFork) return;
          const draft = await deps.documents.drafts.resolveForWrite(input.draftId);
          if (!draft) return;
          await deps.pendingDraft.mutate(
            { projects: [input.projectId], drafts: [draft.id] },
            async () => {
              await deps.documents.writeDocument({
                documentId: input.documentId,
                markdown: input.markdown,
                origin: { type: "user", actorUserId: input.userId as UserId },
                view: { kind: "draft", draftId: draft.id },
              });
            },
          );
        },
      );
      if (input.draftAnchors.length > 0) {
        await deps.comments.anchorCommentsInDraft({
          projectId: input.projectId,
          documentId: input.documentId,
          draftId: input.draftId,
          items: input.draftAnchors,
        });
      }
    },

    async acceptTrackedChangesInLive(input) {
      await runInDrizzleTransaction(
        db,
        {
          label: "import.docx_accept_live",
          writeKeys: { projects: [input.projectId] },
          retryMissingWriteKeys: true,
        },
        async () => {
          await deps.documents.writeDocument({
            documentId: input.documentId,
            markdown: input.markdown,
            origin: { type: "user", actorUserId: input.userId as UserId },
            view: { kind: "live" },
          });
        },
      );
      await deps.documents.refreshDocumentProjection({ documentId: input.documentId });
    },
  };
}
