import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import { contextSources, works } from "@meridian/database/schema";
import type { UndoAnswer, UndoReport } from "@meridian/project-tree";
import { inArray, or } from "drizzle-orm";
import { closedOwnerOf } from "./draft-owner.js";
import { currentDrizzleDb, type DrizzleDb } from "./drizzle-transaction.js";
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

export async function readTreeJudge(
  db: DrizzleDb,
  { projects = [], accounts = [] }: WriteKeys,
): Promise<TreeJudge> {
  const tx = currentDrizzleDb(db);
  const rows =
    projects.length || accounts.length
      ? await tx
          .select({
            id: contextSources.id,
            workId: contextSources.workId,
            rootThreadId: contextSources.rootThreadId,
          })
          .from(contextSources)
          .where(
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
          )
      : [];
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
