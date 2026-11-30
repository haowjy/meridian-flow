import { type WorkLifecycleState, workLifecycleState } from "@meridian/contracts/works";
import { works } from "@meridian/database/schema";
import { asc, inArray } from "drizzle-orm";
import {
  LineageDraftsUnavailableError,
  type LineageOwner,
  lockLineageOwners,
  readLineageOwners,
} from "./draft-owner.js";
import { currentDrizzleDb, type DrizzleDb } from "./drizzle-transaction.js";
import {
  confirmScopedEdits,
  scopedEditLineageRoots,
  scopedEditWorkIds,
} from "./edit-confirmation.js";

export type LockedWorkLifecycle = WorkLifecycleState | "missing";

export class WorkLifecycleUnavailableError extends Error {
  constructor(
    readonly workId: string,
    readonly state: Exclude<LockedWorkLifecycle, "active">,
    readonly workHandle: string | null = null,
  ) {
    super(`Work lifecycle unavailable (${state})`);
    this.name = "WorkLifecycleUnavailableError";
  }
}

export type LockedOwners = {
  works: ReadonlyMap<string, LockedWork>;
  lineages: ReadonlyMap<string, LineageOwner>;
};

export interface LockedWork {
  state: LockedWorkLifecycle;
  handle: string | null;
  projectId: string | null;
}

const lifecycleOf = (row: { archivedAt: Date | null; deletedAt: Date | null } | undefined) =>
  row ? workLifecycleState(row) : "missing";

export async function readOwners(
  db: DrizzleDb,
  workIds: readonly string[],
  lineageRootIds: readonly string[],
): Promise<LockedOwners> {
  const ids = [...new Set(workIds)];
  const rows = ids.length
    ? await currentDrizzleDb(db)
        .select({
          id: works.id,
          projectId: works.projectId,
          handle: works.handle,
          archivedAt: works.archivedAt,
          deletedAt: works.deletedAt,
        })
        .from(works)
        .where(inArray(works.id, ids))
    : [];
  const found = new Map(rows.map((row) => [row.id as string, row]));
  return {
    works: new Map(
      ids.map((id) => [
        id,
        {
          state: lifecycleOf(found.get(id)),
          handle: found.get(id)?.handle ?? null,
          projectId: found.get(id)?.projectId ?? null,
        },
      ]),
    ),
    lineages: await readLineageOwners(db, lineageRootIds),
  };
}

export async function lockWorksInIdOrder(
  db: DrizzleDb,
  workIds: readonly string[],
): Promise<ReadonlyMap<string, LockedWork>> {
  const ids = [...new Set(workIds)].sort();
  const locked = new Map<string, LockedWork>();
  if (ids.length === 0) return locked;
  const rows = await currentDrizzleDb(db)
    .select({
      id: works.id,
      projectId: works.projectId,
      handle: works.handle,
      archivedAt: works.archivedAt,
      deletedAt: works.deletedAt,
    })
    .from(works)
    .where(inArray(works.id, ids))
    .orderBy(asc(works.id))
    .for("no key update");
  const found = new Map(rows.map((row) => [row.id as string, row]));
  for (const id of ids) {
    const row = found.get(id);
    locked.set(id, {
      state: lifecycleOf(row),
      handle: row?.handle ?? null,
      projectId: row?.projectId ?? null,
    });
  }
  return locked;
}

export async function lockWorkLifecycle(
  db: DrizzleDb,
  workId: string,
): Promise<LockedWorkLifecycle> {
  return (await lockWorksInIdOrder(db, [workId])).get(workId)?.state ?? "missing";
}

export async function lockSeamWorks(
  db: DrizzleDb,
  workIds: readonly string[],
  lineageRootIds: readonly string[] = [],
): Promise<LockedOwners> {
  const works = await lockWorksInIdOrder(db, [...workIds, ...scopedEditWorkIds()]);
  const lineages = await lockLineageOwners(db, [...lineageRootIds, ...scopedEditLineageRoots()]);
  const locked = { works, lineages };
  await confirmScopedEdits(locked);
  return locked;
}

export async function requireLockedActiveWorks(
  db: DrizzleDb,
  workIds: readonly string[],
  lineageRootIds: readonly string[] = [],
): Promise<void> {
  const locked = await lockSeamWorks(db, workIds, lineageRootIds);
  for (const workId of [...new Set(workIds)].sort()) {
    const work = locked.works.get(workId);
    if (work && work.state !== "active") {
      throw new WorkLifecycleUnavailableError(workId, work.state, work.handle);
    }
  }
  for (const root of [...new Set(lineageRootIds)].sort()) {
    if (locked.lineages.get(root)?.state !== "active") {
      throw new LineageDraftsUnavailableError(root);
    }
  }
}
