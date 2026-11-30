import type { ProjectId, ThreadId, WorkId } from "@meridian/contracts/runtime";
import * as schema from "@meridian/database/schema";
import { and, eq } from "drizzle-orm";
import { carryRootDraft } from "../../../../shared/draft-owner.js";
import {
  currentDrizzleDb,
  type DrizzleDatabase,
  runInDrizzleTransaction,
} from "../../../../shared/drizzle-transaction.js";
import { lockThreadAndWorks } from "../../../../shared/thread-work-lock.js";
import { WorkLifecycleUnavailableError } from "../../../../shared/work-lifecycle-lock.js";
import { projectWriteKeys } from "../../../../shared/write-key-owners.js";
import type { WorkProjectionMutation } from "../../../projects/adapters/work-projection-mutation.js";
import {
  ThreadMembershipUnavailableError,
  ThreadWorkProjectMismatchError,
  type ThreadWorksRepository,
} from "../../ports/repositories.js";

export function createDrizzleThreadWorksRepository(
  db: DrizzleDatabase,
  workCounts: Pick<WorkProjectionMutation, "recountAfterCommit">,
): ThreadWorksRepository {
  async function carry(projectId: ProjectId, threadId: ThreadId, workId: WorkId) {
    const moved = await carryRootDraft(db, threadId, workId);
    if (moved.length > 0)
      workCounts.recountAfterCommit(projectId, { workIds: moved, lineageRootIds: [] });
  }

  async function mutateMembership<T>(
    threadId: ThreadId,
    targetWorkId: WorkId,
    projectId: ProjectId | undefined,
    operation: (input: {
      activeDb: ReturnType<typeof currentDrizzleDb>;
      projectId: ProjectId;
      currentWorkId: WorkId | null;
    }) => Promise<T>,
  ): Promise<T> {
    const writeKeys = projectId
      ? { projects: [projectId] }
      : await projectWriteKeys(db, "thread", threadId);
    return runInDrizzleTransaction(db, { label: "thread.bind_work", writeKeys }, async () => {
      const activeDb = currentDrizzleDb(db);
      const thread = await lockThreadAndWorks(db, threadId, [targetWorkId]);
      if (!thread || thread.deletedAt) throw new ThreadMembershipUnavailableError(threadId);
      for (const [workId, state] of thread.workStates) {
        if (state !== "active" && (workId === targetWorkId || state !== "archived")) {
          throw new WorkLifecycleUnavailableError(workId, state);
        }
      }
      const [target] = await activeDb
        .select({ projectId: schema.works.projectId })
        .from(schema.works)
        .where(eq(schema.works.id, targetWorkId));
      if (!target || target.projectId !== thread.projectId) {
        throw new ThreadWorkProjectMismatchError(targetWorkId);
      }
      return operation({
        activeDb,
        projectId: thread.projectId,
        currentWorkId: thread.primaryWorkId,
      });
    });
  }

  return {
    async addMembership(
      threadId: ThreadId,
      workId: WorkId,
      isPrimary: boolean,
      projectId?: ProjectId,
    ): Promise<void> {
      return mutateMembership(threadId, workId, projectId, async ({ activeDb, projectId }) => {
        if (isPrimary) {
          await activeDb
            .update(schema.threadWorks)
            .set({ isPrimary: false })
            .where(
              and(
                eq(schema.threadWorks.threadId, threadId),
                eq(schema.threadWorks.isPrimary, true),
              ),
            );
        }

        await activeDb
          .insert(schema.threadWorks)
          .values({
            threadId,
            workId,
            projectId,
            isPrimary,
          })
          .onConflictDoUpdate({
            target: [schema.threadWorks.threadId, schema.threadWorks.workId],
            set: { projectId, isPrimary },
          });
        if (isPrimary) await carry(projectId, threadId, workId);
      });
    },

    async rebindPrimary(threadId, workId, projectId) {
      return mutateMembership(
        threadId,
        workId,
        projectId,
        async ({ activeDb, projectId, currentWorkId }) => {
          if (currentWorkId === workId) {
            return { previousWorkId: currentWorkId, changed: false };
          }

          if (currentWorkId) {
            await activeDb
              .update(schema.threadWorks)
              .set({ isPrimary: false })
              .where(
                and(
                  eq(schema.threadWorks.threadId, threadId),
                  eq(schema.threadWorks.isPrimary, true),
                ),
              );
          }
          await activeDb
            .insert(schema.threadWorks)
            .values({ threadId, workId, projectId, isPrimary: true })
            .onConflictDoUpdate({
              target: [schema.threadWorks.threadId, schema.threadWorks.workId],
              set: { projectId, isPrimary: true },
            });
          await carry(projectId, threadId, workId);
          return { previousWorkId: currentWorkId, changed: true };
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
        .select({ projectId: schema.threads.projectId })
        .from(schema.threads)
        .where(eq(schema.threads.id, threadId));
      if (!thread) throw new ThreadMembershipUnavailableError(threadId);
      await activeDb
        .update(schema.threadWorks)
        .set({ isPrimary: false })
        .where(
          and(eq(schema.threadWorks.threadId, threadId), eq(schema.threadWorks.isPrimary, true)),
        );
      await activeDb
        .insert(schema.threadWorks)
        .values({ threadId, workId, projectId: thread.projectId, isPrimary: true })
        .onConflictDoUpdate({
          target: [schema.threadWorks.threadId, schema.threadWorks.workId],
          set: { projectId: thread.projectId, isPrimary: true },
        });
      await carry(thread.projectId, threadId, workId);
    },

    async listByThread(threadId: ThreadId) {
      return currentDrizzleDb(db)
        .select({ workId: schema.threadWorks.workId, isPrimary: schema.threadWorks.isPrimary })
        .from(schema.threadWorks)
        .where(eq(schema.threadWorks.threadId, threadId));
    },
  };
}
