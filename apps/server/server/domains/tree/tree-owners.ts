import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import { contextSources, works } from "@meridian/database/schema";
import {
  isSourceRoot,
  listRecords,
  sourceIdOf,
  type TreeWriter,
  type UndoAnswer,
  type UndoReport,
} from "@meridian/project-tree";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { type OwnerFate, ownerOfColumns, readOwnerFates } from "../../shared/draft-owner.js";
import {
  currentDrizzleDb,
  type DrizzleDb,
  requireWriteKeys,
} from "../../shared/drizzle-transaction.js";
import { isUuid } from "../../shared/uuid.js";
import type { WriteKeys } from "../../shared/write-keys.js";

export type ClosedSource = { why: ClosedOwnerWhy };

export type TreeJudge = {
  fate(source: string): OwnerFate;
  closed(source: string): boolean;
};

export const OPEN_TREE: TreeJudge = { fate: () => null, closed: () => false };

export const closedAnswer = (judge: TreeJudge, source: string): "closed" | "purged" =>
  judge.fate(source) === "purged" ? "purged" : "closed";

export function answerOf(report: UndoReport, judge: TreeJudge): UndoAnswer {
  if (report.answer !== "undoes") return report.answer;
  const source = report.sources.find(judge.closed);
  return source === undefined ? "undoes" : closedAnswer(judge, source);
}

export function sourcesNamedBy(lists: readonly { writer: TreeWriter }[]): Set<string> {
  const sources = new Set<string>();
  for (const { writer } of lists) {
    for (const record of listRecords(writer.doc)) {
      if (record.type === "create") sources.add(record.source);
      if (record.type === "move") {
        if (isSourceRoot(record.parent)) sources.add(sourceIdOf(record.parent));
        if (isSourceRoot(record.from.parent)) sources.add(sourceIdOf(record.from.parent));
      }
    }
  }
  return sources;
}

export async function readTreeJudge(
  db: DrizzleDb,
  keys: WriteKeys,
  sources: () => Promise<ReadonlySet<string>>,
): Promise<TreeJudge> {
  if (!keys.projects?.length && !keys.accounts?.length) return OPEN_TREE;
  requireWriteKeys(keys);
  return readTreePreviewJudge(db, keys, await sources());
}

export async function readTreePreviewJudge(
  db: DrizzleDb,
  { projects = [], accounts = [] }: WriteKeys,
  sources: ReadonlySet<string>,
): Promise<TreeJudge> {
  if (!projects.length && !accounts.length) return OPEN_TREE;
  const projectId = sql<string | null>`coalesce(${contextSources.projectId}, ${works.projectId})`;
  const rows = await currentDrizzleDb(db)
    .select({
      id: contextSources.id,
      projectId,
      workId: contextSources.workId,
      rootThreadId: contextSources.rootThreadId,
    })
    .from(contextSources)
    .leftJoin(works, eq(works.id, contextSources.workId))
    .where(
      and(
        inArray(contextSources.id, [...sources].filter(isUuid)),
        or(
          projects.length ? inArray(projectId, [...projects]) : undefined,
          accounts.length ? inArray(contextSources.userId, [...accounts]) : undefined,
        ),
      ),
    );
  const owned = rows.flatMap(({ id, projectId, workId, rootThreadId }) => {
    if (!projectId) return [];
    const owner = ownerOfColumns({ projectId, workId, rootThreadId });
    return owner ? [{ id, projectId, owner }] : [];
  });
  const fates = await readOwnerFates(db, owned);
  const bySource = new Map<string, OwnerFate>(rows.map(({ id }) => [id, null]));
  for (const [index, { id }] of owned.entries()) bySource.set(id, fates[index]!);
  const fate: TreeJudge["fate"] = (source) => {
    const found = bySource.get(source);
    return found === undefined ? "purged" : found;
  };
  return { fate, closed: (source) => fate(source) !== null };
}
