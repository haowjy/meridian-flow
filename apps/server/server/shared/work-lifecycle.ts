import { type WorkLifecycleState, workLifecycleState } from "@meridian/contracts/works";
import { works } from "@meridian/database/schema";
import { inArray } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "./drizzle-transaction.js";

export type WorkLifecycleStateOrMissing = WorkLifecycleState | "missing";

export class WorkLifecycleUnavailableError extends Error {
  constructor(
    readonly workId: string,
    readonly state: Exclude<WorkLifecycleStateOrMissing, "active">,
    readonly workHandle: string | null = null,
    readonly deletedAt: string | null = null,
  ) {
    super(`Work lifecycle unavailable (${state})`);
    this.name = "WorkLifecycleUnavailableError";
  }
}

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
