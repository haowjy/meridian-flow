import type { DraftId, ThreadId, UserId, WorkId } from "@meridian/contracts";
import { newDraftId } from "@meridian/contracts";
import type { DraftCounts, DraftDeleteMoved, WorkDraft } from "@meridian/contracts/drafts";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import { deletionPurgeCutoff } from "@meridian/contracts/retention";
import type { Database } from "@meridian/database";
import { documentForks, drafts, threads, works } from "@meridian/database/schema";
import { newId } from "@meridian/project-tree";
import { and, asc, eq, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  requireWriteKeys,
  runInDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import { draftVisibleToSql } from "../../../shared/space-visibility.js";
import type { WorkProjectionMutation } from "../../projects/index.js";
import { type TreeListStore, writeKeysForLists } from "../../tree/index.js";
import {
  listsHoldingDrafts,
  lockDraftForPurge,
  planDraftDisposal,
} from "./drizzle-draft-tree-lists.js";
import { readableDraftCounts } from "./drizzle-work-draft-pending.js";
import { discardTreeRecords } from "./drizzle-work-tree-discard.js";

const DRAFT_PURGE_BATCH = 100;

export type WorkDrafts = {
  listProject(projectId: string, actor: UserId): Promise<WorkDraft[]>;
  list(workId: WorkId, accountId?: UserId): Promise<WorkDraft[]>;
  countReadableByWork(
    workIds: readonly WorkId[],
    actor: UserId,
  ): Promise<ReadonlyMap<WorkId, DraftCounts>>;
  create(input: {
    workId: WorkId;
    projectId: string;
    draftId?: DraftId;
    name?: string | null;
    userId: string;
  }): Promise<WorkDraft | null>;
  rename(input: {
    workId: WorkId;
    projectId: string;
    draftId: DraftId;
    name: string | null;
  }): Promise<WorkDraft | null>;
  remove(input: {
    projectId: string;
    workId: WorkId;
    draftId: DraftId;
    userId: string;
  }): Promise<DraftDeleteMoved | null>;
  restore(input: {
    projectId: string;
    workId: WorkId;
    draftId: DraftId;
    undo?: DraftDeleteMoved;
  }): Promise<WorkDraft | null>;
  purgeDeleted(now?: Date): Promise<number>;
};

export function createDrizzleWorkDrafts(
  db: Database,
  deps: {
    workProjection: Pick<WorkProjectionMutation, "mutate" | "recountAtCommit" | "liveChangedUnder">;
    treeLists: Pick<TreeListStore, "read" | "submit">;
    endRooms(rooms: readonly DocumentRoom[]): Promise<void>;
    publishChatRow?(threadId: ThreadId): void;
  },
): WorkDrafts {
  const tx = () => currentDrizzleDb(db);
  const columns = {
    id: drafts.id,
    workId: drafts.workId,
    number: drafts.number,
    name: drafts.name,
    isDefault: drafts.isDefault,
    pendingDocumentCount: drafts.pendingDocumentCount,
    pendingFolderCount: drafts.pendingFolderCount,
    createdAt: drafts.createdAt,
  };
  type Row = Omit<WorkDraft, "createdAt"> & { createdAt: Date };
  const answer = (row: Row): WorkDraft => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
  });

  async function living(workId: WorkId, draftId: DraftId) {
    const [row] = await tx()
      .select(columns)
      .from(drafts)
      .where(and(eq(drafts.id, draftId), eq(drafts.workId, workId), isNull(drafts.deletedAt)));
    return row ? answer(row) : null;
  }

  const withWork = <T>(projectId: string, workId: WorkId, run: () => Promise<T>) =>
    deps.workProjection.mutate({ projects: [projectId], works: [workId] }, run);

  return {
    async listProject(projectId, actor) {
      const rows = await tx()
        .select(columns)
        .from(drafts)
        .innerJoin(works, eq(works.id, drafts.workId))
        .where(
          and(
            eq(drafts.projectId, projectId),
            isNull(drafts.deletedAt),
            isNull(works.deletedAt),
            isNull(works.archivedAt),
            draftVisibleToSql(drafts.projectId, actor),
          ),
        )
        .orderBy(asc(drafts.workId), asc(drafts.number));
      if (rows.length === 0) return [];
      const counts = new Map(
        (await readableDraftCounts(db, { draftIds: rows.map(({ id }) => id) }, actor)).map(
          (row) => [row.draft_id, row],
        ),
      );
      return rows.map((row) =>
        answer({
          ...row,
          pendingDocumentCount: counts.get(row.id)?.documents ?? 0,
          pendingFolderCount: counts.get(row.id)?.folders ?? 0,
        }),
      );
    },

    async list(workId, accountId) {
      const [rows, counts] = await Promise.all([
        tx()
          .select(columns)
          .from(drafts)
          .where(
            and(
              eq(drafts.workId, workId),
              isNull(drafts.deletedAt),
              accountId ? draftVisibleToSql(drafts.projectId, accountId) : undefined,
            ),
          )
          .orderBy(asc(drafts.number)),
        accountId ? readableDraftCounts(db, { workIds: [workId] }, accountId) : undefined,
      ]);
      if (!counts) return rows.map(answer);
      const byDraft = new Map(counts.map((count) => [count.draft_id, count]));
      return rows.map((row) =>
        answer({
          ...row,
          pendingDocumentCount: byDraft.get(row.id)?.documents ?? 0,
          pendingFolderCount: byDraft.get(row.id)?.folders ?? 0,
        }),
      );
    },

    async countReadableByWork(workIds, actor) {
      const totals = new Map<WorkId, DraftCounts>();
      if (workIds.length === 0) return totals;
      const counts = await readableDraftCounts(db, { workIds }, actor, { activeOnly: true });
      for (const { work_id, documents, folders } of counts) {
        const total = totals.get(work_id) ?? { pendingDocumentCount: 0, pendingFolderCount: 0 };
        total.pendingDocumentCount += documents;
        total.pendingFolderCount += folders;
        totals.set(work_id, total);
      }
      return totals;
    },

    create: ({ projectId, workId, draftId, name, userId }) =>
      withWork(projectId, workId, async () => {
        const [work] = await tx()
          .select({ projectId: works.projectId, isNoWork: works.isNoWork })
          .from(works)
          .where(eq(works.id, workId));
        if (!work || work.isNoWork) return null;
        const id = draftId ?? newDraftId();
        const existing = await living(workId, id);
        if (existing) return existing;
        await tx()
          .insert(drafts)
          .values({
            id,
            projectId: work.projectId,
            workId,
            name: name ?? null,
            createdBy: userId as never,
          })
          .onConflictDoNothing();
        const created = await living(workId, id);
        if (created) deps.workProjection.liveChangedUnder([id]);
        return created;
      }),

    rename: ({ projectId, workId, draftId, name }) =>
      withWork(projectId, workId, async () => {
        await tx()
          .update(drafts)
          .set({ name })
          .where(and(eq(drafts.id, draftId), eq(drafts.workId, workId)));
        const renamed = await living(workId, draftId);
        if (renamed) deps.workProjection.liveChangedUnder([draftId]);
        return renamed;
      }),

    remove: ({ projectId, workId, draftId, userId }) =>
      withWork(projectId, workId, async () => {
        const [deleted] = await tx()
          .update(drafts)
          .set({ deletedAt: sql`now()`, isDefault: false })
          .where(and(eq(drafts.id, draftId), eq(drafts.workId, workId), isNull(drafts.deletedAt)))
          .returning({ deletedAt: sql<string>`${drafts.deletedAt}::text` });
        if (!deleted) return null;
        const [kept] = await tx()
          .select({ id: drafts.id })
          .from(drafts)
          .where(and(eq(drafts.workId, workId), eq(drafts.isDefault, true)));
        let fallback = kept?.id ?? null;
        if (!fallback) {
          const [oldest] = await tx()
            .select({ id: drafts.id })
            .from(drafts)
            .where(and(eq(drafts.workId, workId), isNull(drafts.deletedAt)))
            .orderBy(asc(drafts.createdAt), asc(drafts.id))
            .limit(1);
          fallback = oldest?.id ?? newDraftId();
          if (oldest)
            await tx().update(drafts).set({ isDefault: true }).where(eq(drafts.id, oldest.id));
          else
            await tx()
              .insert(drafts)
              .values({
                id: fallback,
                projectId,
                workId,
                isDefault: true,
                createdBy: userId as never,
              });
        }
        const repointed = await tx()
          .update(threads)
          .set({ draftId: fallback })
          .where(eq(threads.draftId, draftId))
          .returning({ id: threads.id });
        for (const { id } of repointed) deps.publishChatRow?.(id);
        deps.workProjection.recountAtCommit(projectId, { works: [workId] });
        deps.workProjection.liveChangedUnder([draftId]);
        return {
          draftId,
          deletedAt: deleted.deletedAt,
          fallback,
          chats: repointed.map(({ id }) => id),
        };
      }),

    restore: ({ projectId, workId, draftId, undo }) =>
      withWork(projectId, workId, async () => {
        const deletedMatches = undo
          ? sql`${drafts.deletedAt} = ${undo.deletedAt}::timestamptz`
          : isNotNull(drafts.deletedAt);
        const [restored] = await tx()
          .update(drafts)
          .set({ deletedAt: null })
          .where(and(eq(drafts.id, draftId), eq(drafts.workId, workId), deletedMatches))
          .returning(columns);
        if (!restored) return null;
        if (undo && undo.chats.length > 0) {
          const movedBack = await tx()
            .update(threads)
            .set({ draftId })
            .where(and(inArray(threads.id, undo.chats), eq(threads.draftId, undo.fallback)))
            .returning({ id: threads.id });
          for (const { id } of movedBack) deps.publishChatRow?.(id);
        }
        deps.workProjection.recountAtCommit(projectId, { works: [workId] });
        deps.workProjection.liveChangedUnder([draftId]);
        return answer(restored);
      }),

    async purgeDeleted(now = new Date()) {
      const due = await tx()
        .select({ id: drafts.id, workId: drafts.workId, projectId: drafts.projectId })
        .from(drafts)
        .where(lte(drafts.deletedAt, deletionPurgeCutoff(now)))
        .orderBy(asc(drafts.deletedAt))
        .limit(DRAFT_PURGE_BATCH);
      let purged = 0;
      for (const { id, workId, projectId } of due) {
        const forks = await runInDrizzleTransaction(
          db,
          {
            label: "draft.purge",
            retryMissingWriteKeys: true,
            writeKeys: { projects: [projectId] },
          },
          () =>
            withWork(projectId, workId as WorkId, async () => {
              const [locked] = await tx()
                .select({ id: drafts.id })
                .from(drafts)
                .where(
                  and(
                    eq(drafts.id, id),
                    lte(drafts.deletedAt, deletionPurgeCutoff(now)),
                    ne(drafts.isDefault, true),
                  ),
                );
              if (!locked) return null;
              await lockDraftForPurge(db, id);
              const lists = await listsHoldingDrafts(db, [id]);
              requireWriteKeys(writeKeysForLists(lists));
              for (const list of lists)
                if ((await planDraftDisposal(deps.treeLists, list, [id])).length)
                  await discardTreeRecords(deps, { draftId: id, list, commandId: newId() });
              const rooms = await tx()
                .select({ documentId: documentForks.documentId })
                .from(documentForks)
                .where(eq(documentForks.draftId, id))
                .orderBy(asc(documentForks.documentId));
              await tx().delete(drafts).where(eq(drafts.id, id));
              return rooms.map(
                ({ documentId }): DocumentRoom => ({ kind: "fork", draftId: id, documentId }),
              );
            }),
        );
        if (!forks) continue;
        await deps.endRooms(forks);
        purged++;
      }
      return purged;
    },
  };
}
