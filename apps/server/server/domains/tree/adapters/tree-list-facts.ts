import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { TreeListRef } from "@meridian/contracts/protocol";
import { treeLists } from "@meridian/database/schema";
import type { Connection } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import { lineageHasLiveMember } from "../../../shared/draft-owner.js";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../shared/uuid.js";
import type { TreeList } from "../ports/tree-list-store.js";
import { ownerFrom, ownerProjectIdSql } from "../source-owner.js";

function listOwner(ref: TreeListRef) {
  switch (ref.kind) {
    case "project":
      return {
        column: treeLists.projectId,
        id: ref.projectId,
        values: { projectId: ref.projectId },
      };
    case "account":
      return { column: treeLists.userId, id: ref.userId, values: { userId: ref.userId } };
    case "work-scratch":
      return { column: treeLists.workId, id: ref.workId, values: { workId: ref.workId } };
    case "lineage-scratch":
      return {
        column: treeLists.rootThreadId,
        id: ref.rootThreadId,
        values: { rootThreadId: ref.rootThreadId },
      };
  }
}

export async function listIdOf(db: DrizzleDb, list: TreeListRef): Promise<string | null> {
  const { column, id } = listOwner(list);
  const [row] = await currentDrizzleDb(db).execute<{ id: string }>(
    sql`SELECT id::text FROM tree_lists WHERE ${column} = ${id}::uuid`,
  );
  return row?.id ?? null;
}

export async function ensureListId(db: DrizzleDb, list: TreeList): Promise<string | null> {
  const existing = await listIdOf(db, list);
  if (existing || list.kind === "project" || list.kind === "account") return existing;
  const tx = currentDrizzleDb(db);
  const [created] = await tx
    .insert(treeLists)
    .values(listOwner(list).values)
    .onConflictDoNothing()
    .returning({ id: treeLists.id });
  return created?.id ?? listIdOf(tx, list);
}

export function sourcesOf(list: TreeList) {
  switch (list.kind) {
    case "account":
      return sql`s.user_id = ${list.userId}::uuid`;
    case "project":
      return sql`s.scope = 'project' AND s.project_id = ${list.projectId}::uuid`;
    case "work-scratch":
      return sql`s.work_id = ${list.workId}::uuid`;
    case "lineage-scratch":
      return sql`s.root_thread_id = ${list.rootThreadId}::uuid`;
  }
}

export async function treeListOfSource(db: DrizzleDb, sourceId: string): Promise<TreeList> {
  const [row] = await currentDrizzleDb(db).execute<{
    project_id: string | null;
    user_id: string | null;
    work_id: string | null;
    root_thread_id: string | null;
  }>(sql`
    SELECT ${ownerProjectIdSql("s", "w")}::text AS project_id, s.user_id::text AS user_id,
      s.work_id::text, s.root_thread_id::text
    FROM context_sources s LEFT JOIN works w ON w.id = s.work_id
    WHERE s.id = ${sourceId}::uuid`);
  if (!row) throw new Error(`Context source ${sourceId} is gone`);
  if (row.project_id && row.work_id)
    return { kind: "work-scratch", projectId: row.project_id, workId: row.work_id };
  if (row.project_id && row.root_thread_id)
    return { kind: "lineage-scratch", projectId: row.project_id, rootThreadId: row.root_thread_id };
  return ownerFrom({ projectId: row.project_id, userId: row.user_id });
}

export async function keptDrafts(db: DrizzleDb, list: TreeList): Promise<Set<string>> {
  if (list.kind !== "project") return new Set();
  const rows = await currentDrizzleDb(db).execute<{ id: string }>(sql`
    SELECT id FROM drafts WHERE project_id = ${list.projectId}::uuid`);
  return new Set(rows.map(({ id }) => id));
}

export async function listAccess(
  db: DrizzleDb,
  ref: TreeListRef,
  accountId: string,
): Promise<"unknown" | "denied" | { list: TreeList; readOnlyWhy?: ClosedOwnerWhy }> {
  const { id } = listOwner(ref);
  if (!isUuid(id)) return "denied";
  if (ref.kind === "account") return ref.userId === accountId ? { list: ref } : "denied";
  const owner =
    ref.kind === "project"
      ? sql`SELECT ${id}::uuid AS project_id, NULL::text AS closed`
      : ref.kind === "work-scratch"
        ? sql`SELECT w.project_id, CASE
          WHEN w.deleted_at IS NOT NULL THEN 'work_deleted'
          WHEN w.archived_at IS NOT NULL THEN 'work_archived' END AS closed
        FROM works w WHERE w.id = ${id}::uuid AND NOT w.is_no_work`
        : sql`SELECT t.project_id, CASE WHEN NOT ${lineageHasLiveMember(id)} THEN 'chat_frozen' END AS closed
        FROM threads t WHERE t.root_thread_id = ${id}::uuid LIMIT 1`;
  const [row] = await currentDrizzleDb(db).execute<{
    project_id: string;
    owner: string;
    live: boolean;
    closed: ClosedOwnerWhy | null;
  }>(sql`
    SELECT p.id::text AS project_id, p.user_id::text AS owner, p.deleted_at IS NULL AS live, o.closed
    FROM (${owner}) o JOIN projects p ON p.id = o.project_id
  `);
  if (!row) return ref.kind === "lineage-scratch" ? "denied" : "unknown";
  if (!row.live || row.owner !== accountId) return "denied";
  return { list: { ...ref, projectId: row.project_id }, readOnlyWhy: row.closed ?? undefined };
}

export async function readConnection(db: DrizzleDb, list: TreeList): Promise<Connection> {
  const tx = currentDrizzleDb(db);
  const [drafts, rows] = await Promise.all([
    keptDrafts(tx, list),
    tx.execute<{ id: string }>(sql`
      SELECT s.id::text FROM context_sources s WHERE ${sourcesOf(list)}`),
  ]);
  return { drafts, sources: new Set(rows.map((row) => row.id)) };
}
