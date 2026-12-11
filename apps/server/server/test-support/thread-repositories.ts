import type { ThreadId, WorkId } from "@meridian/contracts/runtime";
import type { Turn } from "@meridian/contracts/threads";
import type { Database } from "@meridian/database";
import { works } from "@meridian/database/schema";
import { inArray } from "drizzle-orm";
import { createDrizzleLineageScratchLifecycle } from "../domains/context/index.js";
import type { WorkProjectionMutation } from "../domains/projects/index.js";
import { createDrizzleWorkContextRefreshPublisher } from "../domains/runtime/adapters/drizzle-inbox.js";
import { createDrizzleRepositories } from "../domains/threads/adapters/drizzle/repositories.js";
import {
  buildLocalActiveLineage,
  loadActiveLineage,
  loadLocalActivePath,
} from "../domains/threads/domain/active-lineage.js";
import type {
  InternalThreadRepositories,
  ThreadRepositories,
} from "../domains/threads/ports/repositories.js";
import { currentDrizzleDb } from "../shared/drizzle-transaction.js";

export function quietWorkActivity(
  db: Database,
): Pick<WorkProjectionMutation, "touchWorks" | "recountAtCommit"> {
  return {
    async touchWorks(workIds: readonly WorkId[], activityAt: Date) {
      await currentDrizzleDb(db)
        .update(works)
        .set({ updatedAt: activityAt })
        .where(inArray(works.id, [...workIds]));
    },
    recountAtCommit() {},
  };
}

export function createDrizzleRepositoriesForTest(db: Database): InternalThreadRepositories {
  return createDrizzleRepositories(
    db,
    quietWorkActivity(db),
    createDrizzleLineageScratchLifecycle(db),
    createDrizzleWorkContextRefreshPublisher(db),
  );
}

export async function listLocalConversationTurns(
  repos: Pick<ThreadRepositories, "threads" | "turns">,
  threadId: ThreadId,
): Promise<Turn[]> {
  const thread = await repos.threads.findByIdIncludingDeleted(threadId);
  if (!thread) return [];
  const [raw, handedBack] = await Promise.all([
    loadLocalActivePath(repos.turns, threadId, thread.activeLeafTurnId ?? null),
    repos.turns.listHandedBackIds(threadId),
  ]);
  return buildLocalActiveLineage(raw, handedBack).conversation;
}

export async function findThreadMediaInclusions(
  repos: Pick<ThreadRepositories, "threads" | "turns" | "mediaInclusions">,
  threadId: ThreadId,
) {
  const thread = await repos.threads.findByIdIncludingDeleted(threadId);
  if (!thread) return [];
  const lineage = await loadActiveLineage(repos, thread);
  return repos.mediaInclusions.findForTurns(
    threadId,
    lineage.conversationPath.map((turn) => turn.id),
  );
}
