import type { DraftId, UserId } from "@meridian/contracts";
import type { DraftListScope } from "@meridian/contracts/drafts";
import type { Database } from "@meridian/database";
import { sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { hasSpaceRole, readSpaceRole } from "../../../shared/space-membership.js";
import {
  activeSpaceMounts,
  pendingDocuments,
  pendingFolders,
  type TreeListStore,
} from "../../tree/index.js";
import { treeCutOf } from "./drizzle-draft-tree-lists.js";

export async function scopeAccess(
  db: Database,
  origin: string,
  actor: UserId,
  list: { kind: "project"; projectId: string } | { kind: "account"; userId: string },
) {
  const originRole = await readSpaceRole(db, origin, actor);
  if (!originRole) return { canDiscard: false, canApply: false };
  const editor = hasSpaceRole(originRole, "edit");
  if (list.kind === "account")
    return {
      canDiscard: editor && list.userId === actor,
      canApply: editor && list.userId === actor,
    };
  if (list.projectId === origin) return { canDiscard: editor, canApply: editor };
  const [targetRole, mounts] = await Promise.all([
    readSpaceRole(db, list.projectId, actor),
    editor ? activeSpaceMounts(db, origin, actor) : [],
  ]);
  return {
    canDiscard: editor && targetRole !== null,
    canApply: mounts.some((m) => m.targetSpaceId === list.projectId && m.writable),
  };
}

export function createDraftListScopes(db: Database, tree: Pick<TreeListStore, "read">) {
  return async (draft: DraftId, actor: UserId): Promise<DraftListScope[]> => {
    const tx = currentDrizzleDb(db);
    const [owner] = await tx.execute<{ project_id: string }>(sql`
      SELECT project_id::text FROM drafts WHERE id = ${draft}`);
    if (!owner) return [];
    const origin = owner.project_id;
    const originRole = await readSpaceRole(db, origin, actor);
    if (!originRole) return [];
    const [mounts, lists] = await Promise.all([
      activeSpaceMounts(db, origin, actor),
      tx.execute<{ list_id: string; project_id: string | null; user_id: string | null }>(sql`
        SELECT id::text AS list_id, project_id::text, user_id::text
        FROM tree_lists l WHERE l.project_id = ${origin}::uuid OR l.user_id = ${actor}::uuid
        OR l.project_id IN (
          SELECT m.target_space_id FROM space_mounts m JOIN tree_nodes n ON n.id = m.node_id
          WHERE m.space_id = ${origin}::uuid AND n.trash_record IS NULL
        )
        OR (l.project_id IS NOT NULL AND l.id IN (
          SELECT n.list_id FROM draft_tree_nodes n WHERE n.draft_id = ${draft}
          UNION
          SELECT n.list_id FROM document_forks f JOIN tree_node_ids n ON n.id = f.document_id
          WHERE f.draft_id = ${draft} AND f.pending
        ))`),
    ]);
    const eligible = await Promise.all(
      lists.map(async ({ list_id, project_id, user_id }) => {
        const scope = project_id === origin ? "space" : project_id ? "attached" : "home";
        const list = project_id
          ? { kind: "project" as const, projectId: project_id }
          : { kind: "account" as const, userId: user_id as string };
        const role =
          scope === "attached" && project_id
            ? await readSpaceRole(db, project_id, actor)
            : originRole;
        if (!role) return null;
        return {
          listId: list_id,
          scope,
          targetSpaceId: project_id,
          canApply:
            scope === "attached"
              ? mounts.some((m) => m.targetSpaceId === project_id && m.writable)
              : hasSpaceRole(role, "edit"),
          saw: await treeCutOf(db, tree, draft, list),
        } satisfies Omit<DraftListScope, "pendingDocumentCount" | "pendingFolderCount">;
      }),
    );
    const visible = eligible.filter((list) => list !== null);
    if (!visible.length) return [];
    const ids = sql.join(
      visible.map((s) => sql`${s.listId}::uuid`),
      sql`, `,
    );
    const counts = await tx.execute<{ list_id: string; documents: number; folders: number }>(sql`
      SELECT list_id::text, sum(documents)::int AS documents, sum(folders)::int AS folders FROM (
        SELECT p.list_id, count(*) AS documents, 0 AS folders
        FROM (${pendingDocuments(sql`${draft}`)}) p WHERE p.list_id IN (${ids}) GROUP BY p.list_id
        UNION ALL
        SELECT p.list_id, 0 AS documents, count(*) AS folders
        FROM (${pendingFolders(sql`${draft}`)}) p WHERE p.list_id IN (${ids}) GROUP BY p.list_id
      ) counts GROUP BY list_id`);
    const byList = new Map(counts.map((c) => [c.list_id, c]));
    return visible.map((list) => ({
      ...list,
      pendingDocumentCount: byList.get(list.listId)?.documents ?? 0,
      pendingFolderCount: byList.get(list.listId)?.folders ?? 0,
    }));
  };
}
