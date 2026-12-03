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
import { type DraftTreeList, treeCutOf } from "./drizzle-draft-tree-lists.js";

export function scopeAccess(db: Database, origin: string, actor: UserId) {
  let originRole: ReturnType<typeof readSpaceRole> | undefined;
  let mounts: ReturnType<typeof activeSpaceMounts> | undefined;
  return async (list: DraftTreeList) => {
    originRole ??= readSpaceRole(db, origin, actor);
    const role = await originRole;
    if (!role) return { readable: false, canDiscard: false, canApply: false };
    const editor = hasSpaceRole(role, "edit");
    if (list.kind === "account" || list.projectId === origin) {
      const readable = list.kind === "project" || list.userId === actor;
      return { readable, canDiscard: readable && editor, canApply: readable && editor };
    }
    if (editor) mounts ??= activeSpaceMounts(db, origin, actor);
    const [targetRole, active] = await Promise.all([
      readSpaceRole(db, list.projectId, actor),
      mounts ?? [],
    ]);
    const readable = targetRole !== null;
    return {
      readable,
      canDiscard: readable && editor,
      canApply: readable && active.some((m) => m.targetSpaceId === list.projectId && m.writable),
    };
  };
}

export function createDraftListScopes(db: Database, tree: Pick<TreeListStore, "read">) {
  return async (
    draft: DraftId,
    actor: UserId,
    requestedList?: string,
  ): Promise<DraftListScope[]> => {
    const tx = currentDrizzleDb(db);
    const [owner] = await tx.execute<{ project_id: string }>(sql`
      SELECT project_id::text FROM drafts WHERE id = ${draft}`);
    if (!owner) return [];
    const origin = owner.project_id;
    const lists = await tx.execute<{
      list_id: string;
      project_id: string | null;
      user_id: string | null;
    }>(sql`
        SELECT id::text AS list_id, project_id::text, user_id::text
        FROM tree_lists l WHERE (l.project_id = ${origin}::uuid OR l.user_id = ${actor}::uuid
        OR l.project_id IN (
          SELECT m.target_space_id FROM space_mounts m JOIN tree_nodes n ON n.id = m.node_id
          WHERE m.space_id = ${origin}::uuid AND n.trash_record IS NULL
        )
        OR (l.project_id IS NOT NULL AND l.id IN (
          SELECT n.list_id FROM draft_tree_nodes n WHERE n.draft_id = ${draft}
          UNION
          SELECT n.list_id FROM document_forks f JOIN tree_node_ids n ON n.id = f.document_id
          WHERE f.draft_id = ${draft} AND f.pending
        )))
        ${requestedList ? sql`AND id::text = ${requestedList}` : sql``}`);
    const accessFor = scopeAccess(db, origin, actor);
    const eligible = await Promise.all(
      lists.map(async ({ list_id, project_id, user_id }) => {
        const scope: DraftListScope["scope"] =
          project_id === origin ? "space" : project_id ? "attached" : "home";
        const list = project_id
          ? { kind: "project" as const, projectId: project_id }
          : { kind: "account" as const, userId: user_id as string };
        const { readable, ...access } = await accessFor(list);
        if (!readable) return null;
        return { listId: list_id, scope, targetSpaceId: project_id, ...access, list };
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
    return Promise.all(
      visible.map(async ({ list, ...scope }) => {
        const pendingDocumentCount = byList.get(scope.listId)?.documents ?? 0;
        const pendingFolderCount = byList.get(scope.listId)?.folders ?? 0;
        return {
          ...scope,
          pendingDocumentCount,
          pendingFolderCount,
          saw:
            requestedList || pendingDocumentCount || pendingFolderCount
              ? await treeCutOf(tree, list)
              : null,
        };
      }),
    );
  };
}
