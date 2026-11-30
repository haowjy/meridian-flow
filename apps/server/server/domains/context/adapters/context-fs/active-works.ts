import type { Database } from "@meridian/database";
import { contextSources } from "@meridian/database/schema";
import { inArray } from "drizzle-orm";
import { currentDrizzleDb } from "../../../../shared/drizzle-transaction.js";
import { requireLockedActiveWorks } from "../../../../shared/work-lifecycle-lock.js";
import type { ContextCommandScope } from "../../ports/context-command-transaction.js";

export async function requireActiveContextWorks(
  db: Database,
  scopes: readonly ContextCommandScope[],
  options: {
    workIds?: readonly string[];
    lineageRootIds?: readonly string[];
    sourceIds?: readonly string[];
  } = {},
): Promise<void> {
  const sources = options.sourceIds?.length
    ? await currentDrizzleDb(db)
        .select({ workId: contextSources.workId })
        .from(contextSources)
        .where(inArray(contextSources.id, [...new Set(options.sourceIds)]))
    : [];
  const workIds = [
    ...new Set([
      ...scopes.flatMap((scope) => (scope.workId ? [scope.workId] : [])),
      ...(options.workIds ?? []),
      ...sources.flatMap((source) => (source.workId ? [source.workId] : [])),
    ]),
  ];
  await requireLockedActiveWorks(db, workIds, options.lineageRootIds);
}
