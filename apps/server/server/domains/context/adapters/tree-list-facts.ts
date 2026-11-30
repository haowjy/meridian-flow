import type { Database } from "@meridian/database";
import type { Connection } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { TreeList } from "../ports/tree-list-store.js";
import { ownerFrom, ownerProjectIdSql } from "../tree/source-owner.js";

export async function listIdOf(db: DrizzleDb, list: TreeList): Promise<string | null> {
  const tx = currentDrizzleDb(db as Database);
  const [row] = await tx.execute<{ id: string }>(
    list.kind === "project"
      ? sql`SELECT tree_list_id::text AS id FROM projects WHERE id = ${list.projectId}::uuid`
      : sql`SELECT tree_list_id::text AS id FROM users WHERE id = ${list.userId}::uuid`,
  );
  return row?.id ?? null;
}

export async function treeListOfSource(db: DrizzleDb, sourceId: string): Promise<TreeList> {
  const [row] = await currentDrizzleDb(db as Database).execute<{
    project_id: string | null;
    user_id: string | null;
  }>(sql`
    SELECT ${ownerProjectIdSql("s", "w")}::text AS project_id, s.user_id::text AS user_id
    FROM context_sources s LEFT JOIN works w ON w.id = s.work_id
    WHERE s.id = ${sourceId}::uuid`);
  if (!row) throw new Error(`Context source ${sourceId} is gone`);
  return ownerFrom({ projectId: row.project_id, userId: row.user_id });
}

export async function keptDrafts(db: DrizzleDb, list: TreeList): Promise<Set<string>> {
  return new Set((await keptDraftProjects(db, list)).keys());
}

async function keptDraftProjects(db: DrizzleDb, list: TreeList) {
  const rows = await currentDrizzleDb(db).execute<{ id: string; project_id: string }>(sql`
    SELECT d.id, d.project_id::text FROM drafts d JOIN projects p ON p.id = d.project_id
    WHERE ${list.kind === "project" ? sql`p.id = ${list.projectId}::uuid` : sql`p.user_id = ${list.userId}::uuid`}`);
  return new Map(rows.map(({ id, project_id }) => [id, project_id]));
}

export async function readConnection(
  db: DrizzleDb,
  list: TreeList,
  accountId: string,
): Promise<(Connection & { draftProjects: ReadonlyMap<string, string> }) | null> {
  const tx = currentDrizzleDb(db as Database);
  if (list.kind === "account") {
    const [account] = await tx.execute<{ id: string }>(
      sql`SELECT id::text FROM users WHERE id = ${list.userId}::uuid`,
    );
    if (!account || account.id !== accountId) return null;
  } else {
    const [project] = await tx.execute<{ id: string; owner: string }>(
      sql`SELECT id::text, user_id::text AS owner FROM projects
      WHERE id = ${list.projectId}::uuid AND deleted_at IS NULL`,
    );
    if (!project || project.owner !== accountId) return null;
  }
  const [draftProjects, rows] = await Promise.all([
    keptDraftProjects(tx, list),
    tx.execute<{ id: string }>(sql`
      SELECT s.id::text AS id FROM context_sources s LEFT JOIN works w ON w.id = s.work_id
      WHERE ${
        list.kind === "project"
          ? sql`${ownerProjectIdSql("s", "w")} = ${list.projectId}::uuid`
          : sql`s.user_id = ${list.userId}::uuid`
      }`),
  ]);
  return {
    draftProjects,
    drafts: new Set(draftProjects.keys()),
    sources: new Set(rows.map((row) => row.id)),
  };
}
