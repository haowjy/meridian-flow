import type { RecentDocumentItem } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import {
  projects,
  threads,
  treeLists,
  userRecentDocuments,
  works,
} from "@meridian/database/schema";
import { and, desc, eq, inArray, isNull, lt, not, or, type SQL, sql } from "drizzle-orm";
import { lineageHasLiveMember } from "../../../../shared/draft-owner.js";
import {
  currentDrizzleDb,
  runInDrizzleTransaction,
} from "../../../../shared/drizzle-transaction.js";
import { spaceAccessFor } from "../../../../shared/space-membership.js";
import { chatVisibleToSql, workVisibleToSql } from "../../../../shared/space-visibility.js";
import { classifyAuthoritativeIdentity } from "../../../context/index.js";
import {
  LIVE_TREE,
  mapAuthoritativeFile,
  treeListProjectId,
  visibleDocumentFields,
  visibleDocuments,
  visibleFolders,
} from "../../../tree/index.js";
import {
  type RecentDocumentsRepository,
  RecentDocumentUnavailableError,
  USER_RECENT_DOCUMENTS_CAP,
  USER_RECENT_DOCUMENTS_TOUCH_INTERVAL_MS,
} from "../../ports/recent-documents-repository.js";

const documents = visibleDocuments(LIVE_TREE);
const folders = visibleFolders(LIVE_TREE);

function visibleIdentity(userId: UserId): SQL {
  const predicate = and(
    or(eq(treeLists.userId, userId), spaceAccessFor(userId)),
    or(
      isNull(treeLists.rootThreadId),
      and(
        lineageHasLiveMember(treeLists.rootThreadId),
        chatVisibleToSql(projects.id, userId, {
          visibility: threads.visibility,
          createdByUserId: threads.createdByUserId,
          draftId: threads.draftId,
        }),
      ),
    ),
    or(
      isNull(works.id),
      and(
        isNull(works.deletedAt),
        isNull(works.archivedAt),
        or(eq(works.isNoWork, true), workVisibleToSql(projects.id, userId)),
      ),
    ),
  );
  if (!predicate) throw new Error("Recent document visibility predicate is empty");
  return predicate;
}

type Db = ReturnType<typeof currentDrizzleDb>;

function projectIdentity() {
  return sql`${projects.id} = ${treeListProjectId}`;
}

async function prune(tx: Db, userId: UserId) {
  const stale = await tx
    .select({ documentId: userRecentDocuments.documentId })
    .from(userRecentDocuments)
    .leftJoin(documents, eq(userRecentDocuments.documentId, documents.id))
    .leftJoin(treeLists, eq(documents.listId, treeLists.id))
    .leftJoin(works, eq(treeLists.workId, works.id))
    .leftJoin(threads, eq(threads.id, treeLists.rootThreadId))
    .leftJoin(projects, projectIdentity())
    .where(
      and(
        eq(userRecentDocuments.userId, userId),
        or(isNull(documents.id), not(visibleIdentity(userId))),
      ),
    );
  if (stale.length > 0) {
    await tx.delete(userRecentDocuments).where(
      and(
        eq(userRecentDocuments.userId, userId),
        inArray(
          userRecentDocuments.documentId,
          stale.map((row) => row.documentId),
        ),
      ),
    );
  }
  const overflow = await tx
    .select({ documentId: userRecentDocuments.documentId })
    .from(userRecentDocuments)
    .where(eq(userRecentDocuments.userId, userId))
    .orderBy(desc(userRecentDocuments.openedAt), desc(userRecentDocuments.documentId))
    .offset(USER_RECENT_DOCUMENTS_CAP);
  const overflowIds = overflow.map((row) => row.documentId);
  if (overflowIds.length === 0) return;
  await tx
    .delete(userRecentDocuments)
    .where(
      and(
        eq(userRecentDocuments.userId, userId),
        inArray(userRecentDocuments.documentId, overflowIds),
      ),
    );
}

export function createDrizzleRecentDocumentsRepository(deps: {
  db: Database;
}): RecentDocumentsRepository {
  const db = () => currentDrizzleDb(deps.db);
  return {
    async record(userId: UserId, documentId: DocumentId) {
      return runInDrizzleTransaction(deps.db, async () => {
        const tx = db();
        const [visible] = await tx
          .select({ id: documents.id })
          .from(documents)
          .innerJoin(treeLists, eq(documents.listId, treeLists.id))
          .leftJoin(works, eq(treeLists.workId, works.id))
          .leftJoin(threads, eq(threads.id, treeLists.rootThreadId))
          .leftJoin(projects, projectIdentity())
          .where(and(eq(documents.id, documentId), visibleIdentity(userId)))
          .limit(1);
        if (!visible) throw new RecentDocumentUnavailableError(documentId);
        const now = new Date();
        const touched = await tx
          .insert(userRecentDocuments)
          .values({ userId, documentId, openedAt: now })
          .onConflictDoUpdate({
            target: [userRecentDocuments.userId, userRecentDocuments.documentId],
            set: { openedAt: now },
            setWhere: lt(
              userRecentDocuments.openedAt,
              new Date(now.getTime() - USER_RECENT_DOCUMENTS_TOUCH_INTERVAL_MS),
            ),
          })
          .returning({ documentId: userRecentDocuments.documentId });
        if (touched.length === 0) return false;
        await prune(tx, userId);
        return true;
      });
    },
    async listForProject(projectId: string, userId: UserId) {
      const tx = db();
      const [requestProject] = await tx
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(and(eq(projects.id, projectId as ProjectId), spaceAccessFor(userId)));
      if (!requestProject) return [];
      const rows = await tx
        .select({
          document: visibleDocumentFields(documents),
          source: treeLists,
          sourceProject: projects,
          work: works,
          ownerThreadRef: threads.ref,
          openedAt: userRecentDocuments.openedAt,
        })
        .from(userRecentDocuments)
        .innerJoin(documents, eq(userRecentDocuments.documentId, documents.id))
        .innerJoin(treeLists, eq(documents.listId, treeLists.id))
        .leftJoin(works, eq(treeLists.workId, works.id))
        .leftJoin(threads, eq(threads.id, treeLists.rootThreadId))
        .leftJoin(projects, projectIdentity())
        .where(
          and(
            eq(userRecentDocuments.userId, userId),
            or(eq(projects.id, projectId as ProjectId), eq(treeLists.userId, userId)),
            visibleIdentity(userId),
          ),
        )
        .orderBy(desc(userRecentDocuments.openedAt))
        .limit(USER_RECENT_DOCUMENTS_CAP);

      const sourceIds = [...new Set(rows.flatMap((row) => (row.source ? [row.source.id] : [])))];
      const folderRows = sourceIds.length
        ? await tx
            .select()
            .from(folders)
            .where(inArray(folders.listId, sourceIds as never))
        : [];
      const foldersById = new Map(
        folderRows.map((folder) => [folder.id, { ...folder, deleted: false }]),
      );

      const documentsOut: RecentDocumentItem[] = [];
      for (const row of rows) {
        const { document, source, sourceProject, work, ownerThreadRef, openedAt } = row;
        if (!source) {
          throw new Error(`Recent document ${document.id} is missing source identity`);
        }
        const classification = classifyAuthoritativeIdentity({
          row: { document, source, sourceProject, work, ownerThreadRef },
          requestProjectId: requestProject.id,
          actorUserId: userId,
          foldersById,
        });
        if (classification.kind !== "valid") {
          throw new Error(`Recent document ${document.id} has inconsistent identity`);
        }
        const workHandle = work && !work.isNoWork ? work.handle : null;
        const entry = mapAuthoritativeFile({
          document,
          scope: classification.identity.scope,
          scheme: classification.identity.scheme,
          workId: work?.id ?? null,
          workHandle,
          parentPath: classification.identity.parentPath,
          ownerThreadRef,
        });
        documentsOut.push({
          documentId: document.id,
          projectId: requestProject.id,
          projectName: requestProject.name,
          workHandle,
          scheme: classification.identity.scheme,
          path: entry.uri,
          name: entry.name,
          filetype: document.fileType,
          editable: entry.editable,
          openedAt: openedAt.toISOString(),
        });
      }
      return documentsOut;
    },
  };
}
