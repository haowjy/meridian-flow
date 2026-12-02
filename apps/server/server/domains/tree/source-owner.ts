import { contextSources, works } from "@meridian/database/schema";
import { type SQL, sql } from "drizzle-orm";
import type { TreeList, TreeOwner } from "./ports/tree-list-store.js";

export function ownerProjectIdSql(source: string, work: string): SQL {
  return sql`COALESCE(${sql.identifier(source)}.project_id, ${sql.identifier(work)}.project_id)`;
}

export const sourceOwnerProjectId = sql<
  string | null
>`coalesce(${contextSources.projectId}, ${works.projectId})`;

export function ownerFrom(row: { projectId: string | null; userId: string | null }): TreeOwner {
  if (row.projectId) return { kind: "project", projectId: row.projectId };
  if (row.userId) return { kind: "account", userId: row.userId };
  throw new Error("A source has no owner");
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
