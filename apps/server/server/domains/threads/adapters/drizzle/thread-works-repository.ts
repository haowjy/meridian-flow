import type { ProjectId, ThreadId, WorkId } from "@meridian/contracts/runtime";
import * as schema from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import { type ChatDraftIntent, moveChatDraft } from "../../../../shared/draft-owner.js";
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
import {
  type ChatHintPublisher,
  ThreadMembershipUnavailableError,
  ThreadWorkProjectMismatchError,
  type ThreadWorksRepository,
} from "../../ports/repositories.js";
import { NOOP_CHAT_HINT_PUBLISHER } from "./chat-hint-publisher.js";

export function createDrizzleThreadWorksRepository(
  db: DrizzleDatabase,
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
        aiWriteMode: schema.threads.aiWriteMode,
        workId: schema.threadWorks.workId,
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
          const { workId: currentWorkId } = await readPlacement(threadId);
          const lifecycles = await readWorkLifecycles(
            db,
            currentWorkId ? [currentWorkId, workId] : [workId],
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
            await moveChatDraft(db, threadId, workId);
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
            aiWriteMode: before.aiWriteMode,
            workId: previousWorkId,
            previousWorkId,
          };
          if (thread.deletedAt) return unchanged;
          const named = "draftId" in selection ? selection.draftId : undefined;
          const intent: ChatDraftIntent = named
            ? { kind: "use", draftId: named }
            : "draftIntent" in selection && selection.draftIntent
              ? selection.draftIntent
              : { kind: "workDefault" };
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
                    eq(schema.works.projectId, projectId),
                    isNull(schema.works.deletedAt),
                    isNull(schema.works.archivedAt),
                  ),
                )
            : await tx
                .select({ id: schema.works.id })
                .from(schema.works)
                .where(
                  and(
                    eq(schema.works.projectId, projectId),
                    "workHandle" in selection
                      ? eq(schema.works.handle, selection.workHandle)
                      : "workId" in selection && selection.workId !== null
                        ? eq(schema.works.id, selection.workId)
                        : eq(schema.works.isNoWork, true),
                    isNull(schema.works.deletedAt),
                    isNull(schema.works.archivedAt),
                  ),
                );
          const sameDraft =
            intent.kind === "workDefault" ||
            (intent.kind === "use" && intent.draftId === before.draftId);
          if (!target || (target.id === before.workId && sameDraft)) {
            return unchanged;
          }
          if (target.id !== before.workId) await promote(threadId, target.id, projectId);
          await moveChatDraft(db, threadId, target.id, intent);
          chatHints.publishChatRow(threadId);
          const after = await readPlacement(threadId);
          return {
            draftId: after.draftId,
            aiWriteMode: after.aiWriteMode,
            workId: after.noWork ? null : after.workId,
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
        .select({ projectId: schema.threads.projectId })
        .from(schema.threads)
        .where(eq(schema.threads.id, threadId));
      if (!thread) throw new ThreadMembershipUnavailableError(threadId);
      await promote(threadId, workId, thread.projectId);
      await moveChatDraft(db, threadId, workId);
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
