import type { ThreadId, WorkId } from "@meridian/contracts/runtime";
import { asks, threads, threadWorks } from "@meridian/database/schema";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { continuationOwedSql } from "./ask-continuation-owed.js";
import { currentDrizzleDb, type DrizzleDb } from "./drizzle-transaction.js";

export async function lockThreadAsks(
  db: DrizzleDb,
  threadIds: readonly ThreadId[],
  options: { skipLocked?: boolean } = {},
) {
  if (threadIds.length === 0) return;
  const query = currentDrizzleDb(db)
    .select({ id: asks.id })
    .from(asks)
    .where(
      and(
        inArray(asks.threadId, [...threadIds]),
        or(inArray(asks.status, ["pending", "open"]), continuationOwedSql()),
      ),
    )
    .orderBy(asc(asks.id));
  await (options.skipLocked ? query.for("update", { skipLocked: true }) : query.for("update"));
}

// Distinct from the run-ownership lock seed (81); never share a seed across concerns
export const THREAD_LOCK_SEED = 82n;

export function threadLockKey(threadId: ThreadId): string {
  return `meridian:thread-lock:${threadId}`;
}

export async function lockThreadAsRuntime(
  db: DrizzleDb,
  threadId: ThreadId,
  options: { skipLockedAsks?: boolean } = {},
) {
  await lockThreadAsks(db, [threadId], { skipLocked: options.skipLockedAsks });
  await currentDrizzleDb(db).execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${threadLockKey(threadId)}, ${THREAD_LOCK_SEED}))`,
  );
  return lockThreadForMutation(db, threadId);
}

export async function lockThreadForMutation(db: DrizzleDb, threadId: ThreadId) {
  const activeDb = currentDrizzleDb(db);
  const [thread] = await activeDb
    .select({
      id: threads.id,
      projectId: threads.projectId,
      deletedAt: threads.deletedAt,
      activeLeafTurnId: threads.activeLeafTurnId,
    })
    .from(threads)
    .where(eq(threads.id, threadId))
    .for("no key update");
  return thread ?? null;
}

export function parentsFirst(
  a: { id: string; spawnDepth: number },
  b: { id: string; spawnDepth: number },
): number {
  return a.spawnDepth - b.spawnDepth || a.id.localeCompare(b.id);
}

const treeColumns = {
  id: threads.id,
  deletedAt: threads.deletedAt,
  spawnDepth: threads.spawnDepth,
};

async function findWorkThreadTrees(
  db: DrizzleDb,
  workIds: readonly WorkId[],
  includeMarked: boolean,
  extraThreadIds: readonly ThreadId[],
): Promise<{ threadIds: ThreadId[]; liveThreadIds: ThreadId[] }> {
  const activeDb = currentDrizzleDb(db);
  const roots = workIds.length
    ? await activeDb
        .select(treeColumns)
        .from(threadWorks)
        .innerJoin(threads, eq(threadWorks.threadId, threads.id))
        .where(and(inArray(threadWorks.workId, [...workIds]), eq(threadWorks.isPrimary, true)))
    : [];
  const rows = new Map(roots.map((row) => [row.id, row]));
  if (includeMarked && workIds.length) {
    const marked = await activeDb
      .select(treeColumns)
      .from(threads)
      .where(inArray(threads.deletedByWorkId, [...workIds]));
    for (const row of marked) rows.set(row.id, row);
  }
  let frontier = [...rows.keys()];
  while (frontier.length > 0) {
    const children = await activeDb
      .select(treeColumns)
      .from(threads)
      .where(inArray(threads.parentThreadId, frontier));
    frontier = [];
    for (const child of children) {
      if (rows.has(child.id)) continue;
      rows.set(child.id, child);
      frontier.push(child.id);
    }
  }
  if (extraThreadIds.length) {
    const extras = await activeDb
      .select(treeColumns)
      .from(threads)
      .where(inArray(threads.id, [...extraThreadIds]));
    for (const row of extras) rows.set(row.id, row);
  }
  const ordered = [...rows.values()].sort(parentsFirst);
  return {
    threadIds: ordered.map(({ id }) => id),
    liveThreadIds: ordered.filter(({ deletedAt }) => !deletedAt).map(({ id }) => id),
  };
}

export async function lockWorkChats(
  db: DrizzleDb,
  workIds: readonly WorkId[],
  options: {
    includeMarked?: boolean;
    runtimeThreadLock?: boolean;
    extraThreadIds?: readonly ThreadId[];
    beforeLock?: (threadIds: readonly ThreadId[]) => Promise<void>;
  } = {},
): Promise<{ threadIds: ThreadId[]; liveThreadIds: ThreadId[] }> {
  const tree = await findWorkThreadTrees(
    db,
    workIds,
    options.includeMarked ?? false,
    options.extraThreadIds ?? [],
  );
  await options.beforeLock?.(tree.threadIds);
  for (const [index, threadId] of tree.threadIds.entries()) {
    if (options.runtimeThreadLock)
      await lockThreadAsRuntime(db, threadId, { skipLockedAsks: index > 0 });
    else await lockThreadForMutation(db, threadId);
  }
  return tree;
}
