import type { ProjectId, UserId, WorkId } from "@meridian/contracts";
import type { Database } from "@meridian/database";
import { documentForks, drafts, works } from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import type { CollabDomain } from "../../collab/index.js";
import type { Comments } from "../../comments/index.js";
import type { WorkProjectionMutation } from "../../projects/index.js";
import type { DocxImportFinishingPort } from "../domain/organize/organizer.js";

export function createDrizzleDocxImportFinishing(deps: {
  db: Database;
  documents: CollabDomain;
  pendingDraft: Pick<WorkProjectionMutation, "mutate">;
  comments: Pick<Comments, "importDocxComments" | "anchorCommentsInDraft">;
}): DocxImportFinishingPort {
  const { db } = deps;
  return {
    async resolveActiveWorkDraft(projectId: string, workId: WorkId) {
      const [row] = await db
        .select({ workId: works.id, draftId: drafts.id })
        .from(works)
        .innerJoin(
          drafts,
          and(eq(drafts.workId, works.id), eq(drafts.isDefault, true), isNull(drafts.deletedAt)),
        )
        .where(
          and(
            eq(works.id, workId),
            eq(works.projectId, projectId as ProjectId),
            eq(works.isNoWork, false),
            isNull(works.archivedAt),
          ),
        )
        .limit(1);
      return row ? { workId: row.workId, draftId: row.draftId } : null;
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
          const draft = await deps.documents.drafts.resolveForWrite(
            { kind: "work", workId: input.workId },
            input.draftId,
          );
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
