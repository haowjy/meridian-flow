import { type DraftId, newDraftId } from "@meridian/contracts";
import type { WorkDraft } from "@meridian/contracts/drafts";
import type { ProjectId, ThreadId, WorkId } from "@meridian/contracts/runtime";
import { writeTargetAfterWorkMove } from "@meridian/contracts/works";
import * as schema from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDatabase,
  requireWriteKeys,
  runInDrizzleTransaction,
} from "../../../../shared/drizzle-transaction.js";
import { lockThreadForMutation } from "../../../../shared/thread-work-lock.js";
import {
  readWorkLifecycles,
  WorkLifecycleUnavailableError,
} from "../../../../shared/work-lifecycle.js";
import type { WorkProjectionMutation } from "../../../projects/index.js";
import {
  type ChatHintPublisher,
  ThreadMembershipUnavailableError,
  ThreadWorkProjectMismatchError,
  type ThreadWorksRepository,
} from "../../ports/repositories.js";
import { NOOP_CHAT_HINT_PUBLISHER } from "./chat-hint-publisher.js";

export function createDrizzleThreadWorksRepository(
  db: DrizzleDatabase,
  workProjection: Pick<WorkProjectionMutation, "liveChangedUnder">,
  chatHints: ChatHintPublisher = NOOP_CHAT_HINT_PUBLISHER,
): ThreadWorksRepository {
  async function promote(threadId: ThreadId, workId: WorkId, projectId: ProjectId) {
    const tx = currentDrizzleDb(db);
    await tx
      .update(schema.threadWorks)
      .set({ isPrimary: false })
      .where(
        and(eq(schema.threadWorks.threadId, threadId), eq(schema.threadWorks.isPrimary, true)),
      );
    await tx
      .insert(schema.threadWorks)
      .values({ threadId, workId, projectId, isPrimary: true })
      .onConflictDoUpdate({
        target: [schema.threadWorks.threadId, schema.threadWorks.workId],
        set: { isPrimary: true },
      });
  }

  async function readPlacement(threadId: ThreadId) {
    const [row] = await currentDrizzleDb(db)
      .select({
        draftId: schema.threads.draftId,
        createdByUserId: schema.threads.createdByUserId,
        workId: schema.threadWorks.workId,
        noWork: schema.works.isNoWork,
        workArchivedAt: schema.works.archivedAt,
        workDeletedAt: schema.works.deletedAt,
      })
      .from(schema.threads)
      .leftJoin(
        schema.threadWorks,
        and(
          eq(schema.threadWorks.threadId, schema.threads.id),
          eq(schema.threadWorks.isPrimary, true),
        ),
      )
      .leftJoin(schema.works, eq(schema.works.id, schema.threadWorks.workId))
      .where(eq(schema.threads.id, threadId));
    if (!row) throw new ThreadMembershipUnavailableError(threadId);
    return row;
  }

  return {
    async addMembership(
      threadId: ThreadId,
      workId: WorkId,
      isPrimary: boolean,
      projectId: ProjectId,
    ): Promise<void> {
      return runInDrizzleTransaction(
        db,
        { label: "thread.bind_work", writeKeys: { projects: [projectId] } },
        async () => {
          const tx = currentDrizzleDb(db);
          const thread = await lockThreadForMutation(db, threadId);
          if (!thread || thread.deletedAt) throw new ThreadMembershipUnavailableError(threadId);
          requireWriteKeys({ projects: [thread.projectId] });
          const before = await readPlacement(threadId);
          const lifecycles = await readWorkLifecycles(
            db,
            before.workId ? [before.workId, workId] : [workId],
          );
          for (const [id, { state }] of lifecycles) {
            if (state !== "active" && (id === workId || state !== "archived")) {
              throw new WorkLifecycleUnavailableError(id, state);
            }
          }
          if (lifecycles.get(workId)?.projectId !== thread.projectId) {
            throw new ThreadWorkProjectMismatchError(workId);
          }
          if (isPrimary) {
            await promote(threadId, workId, projectId);
            // Creation is not a move: only clear draftId when moving from an existing primary Work.
            if (before.workId !== null && before.workId !== workId) {
              const [destWork] = await tx
                .select({ isNoWork: schema.works.isNoWork })
                .from(schema.works)
                .where(eq(schema.works.id, workId));
              const nextDraftId = writeTargetAfterWorkMove({
                fromWorkId: before.noWork ? null : before.workId,
                toWorkId: destWork?.isNoWork ? null : workId,
                currentTarget: before.draftId,
              });
              if (nextDraftId !== before.draftId) {
                await tx
                  .update(schema.threads)
                  .set({ draftId: nextDraftId })
                  .where(eq(schema.threads.id, threadId));
              }
            }
            chatHints.publishChatRow(threadId);
          } else {
            await tx
              .insert(schema.threadWorks)
              .values({ threadId, workId, projectId, isPrimary: false })
              .onConflictDoUpdate({
                target: [schema.threadWorks.threadId, schema.threadWorks.workId],
                set: { projectId, isPrimary: false },
              });
          }
        },
      );
    },

    async setPlacement(threadId, projectId, selection) {
      return runInDrizzleTransaction(
        db,
        { label: "thread.set_placement", writeKeys: { projects: [projectId] } },
        async () => {
          const tx = currentDrizzleDb(db);
          const thread = await lockThreadForMutation(db, threadId);
          if (thread?.projectId !== projectId) throw new ThreadMembershipUnavailableError(threadId);
          const before = await readPlacement(threadId);
          const previousWorkId = before.noWork ? null : before.workId;
          const unchanged = {
            draftId: before.draftId,
            workId: previousWorkId,
            previousWorkId,
          };
          if (thread.deletedAt) return unchanged;

          if ("draftId" in selection) {
            if (selection.create) {
              if (
                before.noWork ||
                !before.workId ||
                before.workArchivedAt !== null ||
                before.workDeletedAt !== null
              ) {
                return unchanged;
              }
              if (selection.workId && selection.workId !== before.workId) {
                return unchanged;
              }
              const newId = (selection.draftId ?? newDraftId()) as DraftId;
              await tx
                .insert(schema.drafts)
                .values({
                  id: newId,
                  projectId,
                  workId: before.workId,
                  createdBy: (selection.userId ?? before.createdByUserId) as never,
                })
                .onConflictDoNothing();
              const [draftRow] = await tx
                .select({
                  id: schema.drafts.id,
                  workId: schema.drafts.workId,
                  number: schema.drafts.number,
                  name: schema.drafts.name,
                  pendingDocumentCount: schema.drafts.pendingDocumentCount,
                  pendingFolderCount: schema.drafts.pendingFolderCount,
                  createdAt: schema.drafts.createdAt,
                })
                .from(schema.drafts)
                .where(
                  and(
                    eq(schema.drafts.id, newId),
                    eq(schema.drafts.workId, before.workId),
                    isNull(schema.drafts.deletedAt),
                  ),
                );
              if (!draftRow) return unchanged;
              workProjection.liveChangedUnder([draftRow.id]);
              if (before.draftId !== draftRow.id) {
                await tx
                  .update(schema.threads)
                  .set({ draftId: draftRow.id })
                  .where(eq(schema.threads.id, threadId));
                chatHints.publishChatRow(threadId);
              }
              const draft: WorkDraft = {
                ...draftRow,
                createdAt: draftRow.createdAt.toISOString(),
              };
              return {
                draftId: draftRow.id,
                workId: previousWorkId,
                previousWorkId,
                draft,
              };
            }

            let settled: DraftId | null = null;
            if (selection.draftId !== null) {
              if (before.noWork || !before.workId) return unchanged;
              const [living] = await tx
                .select({ id: schema.drafts.id })
                .from(schema.drafts)
                .where(
                  and(
                    eq(schema.drafts.id, selection.draftId),
                    eq(schema.drafts.projectId, projectId),
                    eq(schema.drafts.workId, before.workId),
                    isNull(schema.drafts.deletedAt),
                  ),
                );
              if (!living) return unchanged;
              settled = living.id;
            }
            if (settled !== before.draftId) {
              await tx
                .update(schema.threads)
                .set({ draftId: settled })
                .where(eq(schema.threads.id, threadId));
              chatHints.publishChatRow(threadId);
            }
            return {
              draftId: settled,
              workId: previousWorkId,
              previousWorkId,
            };
          }

          const [target] = await tx
            .select({ id: schema.works.id, isNoWork: schema.works.isNoWork })
            .from(schema.works)
            .where(
              and(
                eq(schema.works.projectId, projectId),
                "workHandle" in selection
                  ? eq(schema.works.handle, selection.workHandle)
                  : selection.workId !== null
                    ? eq(schema.works.id, selection.workId)
                    : eq(schema.works.isNoWork, true),
                isNull(schema.works.deletedAt),
                isNull(schema.works.archivedAt),
              ),
            );
          if (!target) return unchanged;
          const nextWorkId = target.isNoWork ? null : target.id;
          if (target.id !== before.workId) await promote(threadId, target.id, projectId);
          const nextDraftId = writeTargetAfterWorkMove({
            fromWorkId: previousWorkId,
            toWorkId: nextWorkId,
            currentTarget: before.draftId,
          });
          if (nextDraftId !== before.draftId) {
            await tx
              .update(schema.threads)
              .set({ draftId: nextDraftId })
              .where(eq(schema.threads.id, threadId));
          }
          if (target.id !== before.workId || nextDraftId !== before.draftId) {
            chatHints.publishChatRow(threadId);
          }
          return {
            draftId: nextDraftId,
            workId: nextWorkId,
            previousWorkId,
          };
        },
      );
    },

    async findPrimary(threadId: ThreadId) {
      const [row] = await currentDrizzleDb(db)
        .select({ workId: schema.threadWorks.workId })
        .from(schema.threadWorks)
        .where(
          and(eq(schema.threadWorks.threadId, threadId), eq(schema.threadWorks.isPrimary, true)),
        );
      return row ?? null;
    },

    async rebindPrimaryForRestore(threadId, workId) {
      const activeDb = currentDrizzleDb(db);
      const [thread] = await activeDb
        .select({ projectId: schema.threads.projectId, draftId: schema.threads.draftId })
        .from(schema.threads)
        .where(eq(schema.threads.id, threadId));
      if (!thread) throw new ThreadMembershipUnavailableError(threadId);
      await promote(threadId, workId, thread.projectId);
      const [work] = await activeDb
        .select({ isNoWork: schema.works.isNoWork })
        .from(schema.works)
        .where(eq(schema.works.id, workId));
      let nextDraftId: DraftId | null = null;
      if (work && !work.isNoWork && thread.draftId) {
        const [living] = await activeDb
          .select({ id: schema.drafts.id })
          .from(schema.drafts)
          .where(
            and(
              eq(schema.drafts.id, thread.draftId),
              eq(schema.drafts.workId, workId),
              isNull(schema.drafts.deletedAt),
            ),
          );
        nextDraftId = living?.id ?? null;
      }
      if (nextDraftId !== thread.draftId) {
        await activeDb
          .update(schema.threads)
          .set({ draftId: nextDraftId })
          .where(eq(schema.threads.id, threadId));
      }
      chatHints.publishChatRow(threadId);
    },

    async listByThread(threadId: ThreadId) {
      return currentDrizzleDb(db)
        .select({ workId: schema.threadWorks.workId, isPrimary: schema.threadWorks.isPrimary })
        .from(schema.threadWorks)
        .where(eq(schema.threadWorks.threadId, threadId));
    },
  };
}
