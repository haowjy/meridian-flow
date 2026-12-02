import { threads, treeLists, works } from "@meridian/database/schema";
import { type SQL, sql } from "drizzle-orm";
import type { TreeList, TreeOwner } from "./ports/tree-list-store.js";

export const treeListProjectId = sql<
  string | null
>`coalesce(${treeLists.projectId}, ${works.projectId}, ${threads.projectId})`;

export const listProjectIdSql = sql`coalesce(tl.project_id, w.project_id, root.project_id)`;

export const listOwnerJoins = sql`
  LEFT JOIN works w ON w.id = tl.work_id
  LEFT JOIN threads root ON root.id = tl.root_thread_id
  LEFT JOIN projects p ON p.id = ${listProjectIdSql}`;

export const listMountSql = sql`CASE WHEN tl.user_id IS NOT NULL THEN 'home'
  WHEN tl.project_id IS NOT NULL THEN 'space' ELSE 'scratch' END`;

export function ownerFrom(row: { projectId: string | null; userId: string | null }): TreeOwner {
  if (row.projectId) return { kind: "project", projectId: row.projectId };
  if (row.userId) return { kind: "account", userId: row.userId };
  throw new Error("A tree list has no owner");
}

export function ownerColumns(owner: TreeList): { projectId: string | null; userId: string | null } {
  return owner.kind !== "account"
    ? { projectId: owner.projectId, userId: null }
    : { projectId: null, userId: owner.userId };
}

export function sameOwner(a: TreeOwner, b: TreeOwner): boolean {
  return a.kind === "project"
    ? b.kind === "project" && a.projectId === b.projectId
    : b.kind === "account" && a.userId === b.userId;
}

export function ownedByRequest(
  owner: TreeList,
  request: { projectId: string | null; accountId: string | null },
): boolean {
  return owner.kind !== "account"
    ? owner.projectId === request.projectId
    : owner.userId === request.accountId;
}

export function ownedByRequestSql(
  columns: { projectId: SQL; userId: SQL },
  request: { projectId: SQL; accountId: SQL },
): SQL {
  return sql`(${columns.projectId} = ${request.projectId} OR ${columns.userId} = ${request.accountId})`;
}
