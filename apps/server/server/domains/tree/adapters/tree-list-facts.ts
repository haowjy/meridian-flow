import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { SpaceRole } from "@meridian/contracts/projects";
import type { TreeListRef } from "@meridian/contracts/protocol";
import type { ThreadVisibility } from "@meridian/contracts/threads";
import { projects, treeLists } from "@meridian/database/schema";
import type { Connection } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import { lineageHasLiveMember } from "../../../shared/draft-owner.js";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";
import { hasSpaceRole, memberRoleSql } from "../../../shared/space-membership.js";
import {
  getToolReadCache,
  invalidateToolReadCacheListIds,
} from "../../../shared/tool-read-cache.js";
import { isUuid } from "../../../shared/uuid.js";
import type { TreeList } from "../ports/tree-list-store.js";
import { listOwnerJoins, listProjectIdSql, ownerFrom } from "../source-owner.js";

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
  const cache = getToolReadCache()?.listIds;
  const key = `${list.kind}:${id}`;
  if (cache) {
    const existing = cache.get(key);
    if (existing) return existing;
    const pending = currentDrizzleDb(db)
      .execute<{ id: string }>(sql`SELECT id::text FROM tree_lists WHERE ${column} = ${id}::uuid`)
      .then(
        ([row]) => {
          const found = row?.id ?? null;
          if (found === null) cache.delete(key);
          return found;
        },
        (cause) => {
          cache.delete(key);
          throw cause;
        },
      );
    cache.set(key, pending);
    return pending;
  }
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
  if (created?.id) {
    invalidateToolReadCacheListIds();
    return created.id;
  }
  return listIdOf(tx, list);
}

export async function treeListById(db: DrizzleDb, listId: string): Promise<TreeList | null> {
  const [row] = await currentDrizzleDb(db).execute<{
    project_id: string | null;
    user_id: string | null;
    work_id: string | null;
    root_thread_id: string | null;
  }>(sql`
    SELECT ${listProjectIdSql}::text AS project_id, tl.user_id::text AS user_id,
      tl.work_id::text, tl.root_thread_id::text
    FROM tree_lists tl ${listOwnerJoins}
    WHERE tl.id = ${listId}::uuid`);
  if (!row) return null;
  if (row.project_id && row.work_id)
    return { kind: "work-scratch", projectId: row.project_id, workId: row.work_id };
  if (row.project_id && row.root_thread_id)
    return { kind: "lineage-scratch", projectId: row.project_id, rootThreadId: row.root_thread_id };
  return ownerFrom({ projectId: row.project_id, userId: row.user_id });
}

export async function keptDrafts(db: DrizzleDb, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await currentDrizzleDb(db).execute<{ id: string }>(sql`
    SELECT id FROM drafts WHERE id IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )}) ORDER BY id FOR KEY SHARE`);
  return new Set(rows.map(({ id }) => id));
}

export async function listAccess(
  db: DrizzleDb,
  ref: TreeListRef,
  accountId: string,
): Promise<
  | "unknown"
  | "denied"
  | { list: TreeList; permission: "read" | "write"; readOnlyWhy?: ClosedOwnerWhy }
> {
  const { id } = listOwner(ref);
  if (!isUuid(id)) return "denied";
  if (ref.kind === "account")
    return ref.userId === accountId ? { list: ref, permission: "write" } : "denied";
  const owner =
    ref.kind === "project"
      ? sql`SELECT ${id}::uuid AS project_id, NULL::text AS closed, NULL::text AS creator, NULL::text AS visibility`
      : ref.kind === "work-scratch"
        ? sql`SELECT w.project_id, CASE
          WHEN w.deleted_at IS NOT NULL THEN 'work_deleted'
          WHEN w.archived_at IS NOT NULL THEN 'work_archived' END AS closed, NULL::text AS creator, NULL::text AS visibility
        FROM works w WHERE w.id = ${id}::uuid AND NOT w.is_no_work`
        : sql`SELECT t.project_id, CASE WHEN NOT ${lineageHasLiveMember(id)} THEN 'chat_frozen' END AS closed, t.created_by_user_id::text AS creator, t.visibility
        FROM threads t WHERE t.id = ${id}::uuid AND t.root_thread_id = t.id`;
  const [row] = await currentDrizzleDb(db).execute<{
    project_id: string;
    role: SpaceRole | null;
    creator: string | null;
    visibility: ThreadVisibility | null;
    live: boolean;
    closed: ClosedOwnerWhy | null;
  }>(sql`
    SELECT projects.id::text AS project_id, ${memberRoleSql(projects.id, accountId)} AS role,
      projects.deleted_at IS NULL AS live, o.closed, o.creator, o.visibility
    FROM (${owner}) o JOIN projects ON projects.id = o.project_id
  `);
  if (!row) return "unknown";
  if (!row.live || !row.role || (row.visibility === "private" && row.creator !== accountId))
    return "denied";
  const canWrite =
    hasSpaceRole(row.role, "edit") && (row.creator === null || row.creator === accountId);
  return {
    list: { ...ref, projectId: row.project_id },
    permission: canWrite ? "write" : "read",
    readOnlyWhy: row.closed ?? undefined,
  };
}

export async function readConnection(
  db: DrizzleDb,
  list: TreeList,
  accountId: string,
): Promise<Connection> {
  if (list.kind !== "project") return { drafts: new Set() };
  const rows = await currentDrizzleDb(db).execute<{ id: string }>(sql`
    SELECT d.id FROM drafts d JOIN projects p ON p.id = d.project_id
    WHERE p.deleted_at IS NULL
      AND ${memberRoleSql(sql`d.project_id`, accountId)} IN ('edit', 'owner')
      AND (d.work_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM threads t WHERE t.draft_id = d.id AND t.root_thread_id = t.id
          AND t.created_by_user_id = ${accountId}::uuid
      ))
      AND (d.project_id = ${list.projectId}::uuid OR EXISTS (
        SELECT 1 FROM space_mounts m JOIN tree_nodes n ON n.id = m.node_id
        WHERE m.space_id = d.project_id AND m.target_space_id = ${list.projectId}::uuid
          AND m.mode = 'edit' AND n.trash_record IS NULL
      ))`);
  return { drafts: new Set(rows.map(({ id }) => id)) };
}
