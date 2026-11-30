import { type WorkLifecycleState, workLifecycleState } from "@meridian/contracts/works";
import { works } from "@meridian/database/schema";
import { inArray } from "drizzle-orm";
import {
  LineageDraftsUnavailableError,
  type LineageOwner,
  readLineageOwners,
} from "./draft-owner.js";
import { currentDrizzleDb, type DrizzleDb, requireWriteKeys } from "./drizzle-transaction.js";
import { confirmScopedEdits } from "./edit-confirmation.js";

export type WorkLifecycleStateOrMissing = WorkLifecycleState | "missing";

export class WorkLifecycleUnavailableError extends Error {
  constructor(
    readonly workId: string,
    readonly state: Exclude<WorkLifecycleStateOrMissing, "active">,
    readonly workHandle: string | null = null,
  ) {
    super(`Work lifecycle unavailable (${state})`);
    this.name = "WorkLifecycleUnavailableError";
  }
}

export type DraftOwnerStates = {
  works: ReadonlyMap<string, WorkLifecycle>;
  lineages: ReadonlyMap<string, LineageOwner>;
};

export interface WorkLifecycle {
  state: WorkLifecycleStateOrMissing;
  handle: string | null;
  projectId: string | null;
}

const lifecycleOf = (row: { archivedAt: Date | null; deletedAt: Date | null } | undefined) =>
  row ? workLifecycleState(row) : "missing";

export async function readWorkLifecycles(
  db: DrizzleDb,
  workIds: readonly string[],
): Promise<ReadonlyMap<string, WorkLifecycle>> {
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
  return new Map(
    ids.map((id) => {
      const row = found.get(id);
      return [
        id,
        {
          state: lifecycleOf(row),
          handle: row?.handle ?? null,
          projectId: row?.projectId ?? null,
        },
      ];
    }),
  );
}

export async function readOwners(
  db: DrizzleDb,
  workIds: readonly string[],
  lineageRootIds: readonly string[],
): Promise<DraftOwnerStates> {
  const [works, lineages] = await Promise.all([
    readWorkLifecycles(db, workIds),
    readLineageOwners(db, lineageRootIds),
  ]);
  return { works, lineages };
}

export async function requireActiveOwners(
  db: DrizzleDb,
  workIds: readonly string[],
  lineageRootIds: readonly string[] = [],
): Promise<void> {
  await confirmScopedEdits();
  const owners = await readOwners(db, workIds, lineageRootIds);
  requireWriteKeys({
    projects: [...owners.works.values(), ...owners.lineages.values()].flatMap((owner) =>
      owner.projectId ? [owner.projectId] : [],
    ),
  });
  for (const workId of [...new Set(workIds)].sort()) {
    const work = owners.works.get(workId);
    if (work && work.state !== "active") {
      throw new WorkLifecycleUnavailableError(workId, work.state, work.handle);
    }
  }
  for (const root of [...new Set(lineageRootIds)].sort()) {
    if (owners.lineages.get(root)?.state !== "active") {
      throw new LineageDraftsUnavailableError(root);
    }
  }
}
