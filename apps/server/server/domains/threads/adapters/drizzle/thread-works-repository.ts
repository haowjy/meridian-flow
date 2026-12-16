import type { DraftId } from "@meridian/contracts";
import type { ProjectId, ThreadId, WorkId } from "@meridian/contracts/runtime";
import * as schema from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import { moveChatDraft } from "../../../../shared/draft-owner.js";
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
  workCounts: Pick<WorkProjectionMutation, "recountAtCommit">,
  chatHints: ChatHintPublisher = NOOP_CHAT_HINT_PUBLISHER,
): ThreadWorksRepository {
  async function carry(
    projectId: ProjectId,
    threadId: ThreadId,
    workId: WorkId,
    draftId?: DraftId | null,
  ) {
    const carried = await moveChatDraft(db, threadId, workId, draftId);
    if (carried) workCounts.recountAtCommit(projectId, { workIds: [workId], draftIds: [] });
  }

  async function mutateMembership<T>(
    threadId: ThreadId,
    targetWorkId: WorkId,
    projectId: ProjectId,
    operation: (input: {
      activeDb: ReturnType<typeof currentDrizzleDb>;
      projectId: ProjectId;
      currentWorkId: WorkId | null;
    }) => Promise<T>,
  ): Promise<T> {
    const writeKeys = { projects: [projectId] };
    return runInDrizzleTransaction(db, { label: "thread.bind_work", writeKeys }, async () => {
      const activeDb = currentDrizzleDb(db);
      const thread = await lockThreadForMutation(db, threadId);
      if (!thread || thread.deletedAt) throw new ThreadMembershipUnavailableError(threadId);
      requireWriteKeys({ projects: [thread.projectId] });
      const [primary] = await activeDb
        .select({ workId: schema.threadWorks.workId })
        .from(schema.threadWorks)
        .where(
          and(eq(schema.threadWorks.threadId, threadId), eq(schema.threadWorks.isPrimary, true)),
        );
      const lifecycles = await readWorkLifecycles(
        db,
        primary ? [primary.workId, targetWorkId] : [targetWorkId],
      );
      for (const [workId, { state }] of lifecycles) {
        if (state !== "active" && (workId === targetWorkId || state !== "archived")) {
          throw new WorkLifecycleUnavailableError(workId, state);
        }
      }
      if (lifecycles.get(targetWorkId)?.projectId !== thread.projectId) {
        throw new ThreadWorkProjectMismatchError(targetWorkId);
      }
      return operation({
        activeDb,
        projectId: thread.projectId,
        currentWorkId: primary?.workId ?? null,
      });
    });
  }

  return {
    async addMembership(
      threadId: ThreadId,
      workId: WorkId,
      isPrimary: boolean,
      projectId: ProjectId,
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
        if (isPrimary) {
          await carry(projectId, threadId, workId);
          chatHints.publishChatRow(threadId);
        }
      });
    },

    async rebindPrimary(threadId, workId, projectId, draftId) {
      return mutateMembership(
        threadId,
        workId,
        projectId,
        async ({ activeDb, projectId, currentWorkId }) => {
          if (currentWorkId === workId) {
            await carry(projectId, threadId, workId, draftId);
            if (draftId !== undefined) chatHints.publishChatRow(threadId);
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
          await carry(projectId, threadId, workId, draftId);
          chatHints.publishChatRow(threadId);
          return { previousWorkId: currentWorkId, changed: true };
        },
      );
    },

    async setPlacement(threadId, projectId, selection) {
      return runInDrizzleTransaction(
        db,
        { label: "thread.set_placement", writeKeys: { projects: [projectId] } },
        async () => {
          const tx = currentDrizzleDb(db);
          const named = "draftId" in selection ? selection.draftId : null;
          const [target] = named
            ? await tx
                .select({ id: schema.works.id })
                .from(schema.drafts)
                .innerJoin(schema.works, eq(schema.works.id, schema.drafts.workId))
                .where(
                  and(
                    eq(schema.drafts.id, named),
                    eq(schema.drafts.projectId, projectId),
                    isNull(schema.drafts.deletedAt),
                    isNull(schema.works.deletedAt),
                    isNull(schema.works.archivedAt),
                  ),
                )
            : "workId" in selection
              ? await tx
                  .select({ id: schema.works.id })
                  .from(schema.works)
                  .where(
                    and(
                      eq(schema.works.projectId, projectId),
                      selection.workId === null
                        ? eq(schema.works.isNoWork, true)
                        : eq(schema.works.id, selection.workId),
                      isNull(schema.works.deletedAt),
                      isNull(schema.works.archivedAt),
                    ),
                  )
              : [];
          if (target) await this.rebindPrimary(threadId, target.id, projectId, named);
          const [chat] = await tx
            .select({
              draftId: schema.threads.draftId,
              workId: schema.works.id,
              noWork: schema.works.isNoWork,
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
            .where(and(eq(schema.threads.id, threadId), eq(schema.threads.projectId, projectId)));
          if (!chat) throw new ThreadMembershipUnavailableError(threadId);
          return { draftId: chat.draftId, workId: chat.noWork ? null : chat.workId };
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
