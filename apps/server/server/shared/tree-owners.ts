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
import { and, inArray, or, type SQL } from "drizzle-orm";
import { closedOwnerOf } from "./draft-owner.js";
import { currentDrizzleDb, type DrizzleDb, requireWriteKeys } from "./drizzle-transaction.js";
import { isUuid } from "./uuid.js";
import { type DraftOwnerStates, readOwners } from "./work-lifecycle.js";
import type { WriteKeys } from "./write-keys.js";

type SourceOwner = { workId: string | null; rootThreadId: string | null };

function closedWhyOf(owner: SourceOwner, owners: DraftOwnerStates): ClosedOwnerWhy | null {
  if (owner.workId) return closedOwnerOf(owners.works.get(owner.workId)?.state ?? "missing");
  if (owner.rootThreadId)
    return closedOwnerOf(owners.lineages.get(owner.rootThreadId)?.state ?? "frozen");
  return null;
}

export type ClosedSource = { why: ClosedOwnerWhy };

type SourceFate = ({ kind: "closed" } & ClosedSource) | { kind: "gone" };

export type TreeJudge = {
  fate(source: string): SourceFate | null;
  closed(source: string): boolean;
};

export const OPEN_TREE: TreeJudge = { fate: () => null, closed: () => false };

export const closedAnswer = (judge: TreeJudge, source: string): "closed" | "purged" =>
  judge.fate(source)?.kind === "gone" ? "purged" : "closed";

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

export function readTreePreviewJudge(
  db: DrizzleDb,
  keys: WriteKeys,
  sources: ReadonlySet<string>,
): Promise<TreeJudge> {
  return readSources(db, keys, inArray(contextSources.id, [...sources].filter(isUuid)));
}

export function readConnectionTreeJudge(db: DrizzleDb, keys: WriteKeys): Promise<TreeJudge> {
  return readSources(db, keys);
}

async function readSources(
  db: DrizzleDb,
  { projects = [], accounts = [] }: WriteKeys,
  named?: SQL,
): Promise<TreeJudge> {
  if (!projects.length && !accounts.length) return OPEN_TREE;
  const tx = currentDrizzleDb(db);
  const rows = await tx
    .select({
      id: contextSources.id,
      workId: contextSources.workId,
      rootThreadId: contextSources.rootThreadId,
    })
    .from(contextSources)
    .where(
      and(
        named,
        or(
          projects.length ? inArray(contextSources.projectId, [...projects]) : undefined,
          projects.length
            ? inArray(
                contextSources.workId,
                tx
                  .select({ id: works.id })
                  .from(works)
                  .where(inArray(works.projectId, [...projects])),
              )
            : undefined,
          accounts.length ? inArray(contextSources.userId, [...accounts]) : undefined,
        ),
      ),
    );
  const owners = await readOwners(
    db,
    rows.flatMap((row) => (row.workId ? [row.workId] : [])),
    rows.flatMap((row) => (!row.workId && row.rootThreadId ? [row.rootThreadId] : [])),
  );
  const sources = new Map(rows.map((row) => [row.id, closedWhyOf(row, owners)]));
  const fate: TreeJudge["fate"] = (source) => {
    if (!sources.has(source)) return { kind: "gone" };
    const why = sources.get(source);
    return why ? { kind: "closed", why } : null;
  };
  return { fate, closed: (source) => fate(source) !== null };
}
