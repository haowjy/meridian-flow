import type { DraftId, ProjectId, UserId } from "@meridian/contracts";
import type { DraftListScope } from "@meridian/contracts/drafts";
import type { Database } from "@meridian/database";
import { sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { hasSpaceRole, readSpaceRole } from "../../../shared/space-membership.js";
import { canViewDraft } from "../../../shared/space-visibility.js";
import { contextSpaceMounts, pendingDocuments, pendingFolders } from "../../tree/index.js";

type ScopeAccess = Pick<DraftListScope, "scope" | "canApply" | "canDiscard">;

export async function scopeAccess(db: Database, origin: ProjectId, actor: UserId) {
  const [role, mounts] = await Promise.all([
    readSpaceRole(db, origin, actor),
    contextSpaceMounts(db, origin, actor),
  ]);
  const access = new Map<ProjectId, ScopeAccess>();
  if (!canViewDraft(role)) return access;
  const canDiscard = hasSpaceRole(role, "edit");
  for (const { targetSpaceId, writable } of mounts) {
    access.set(targetSpaceId, {
      scope: "attached",
      canApply: writable || (access.get(targetSpaceId)?.canApply ?? false),
      canDiscard,
    });
  }
  access.set(origin, { scope: "space", canApply: canDiscard, canDiscard });
  return access;
}

export function createDraftListScopes(db: Database) {
  return async (
    draft: DraftId,
    actor: UserId,
    requestedList?: string,
  ): Promise<DraftListScope[]> => {
    const tx = currentDrizzleDb(db);
    const [owner] = await tx.execute<{ project_id: string; work_ended: boolean }>(sql`
      SELECT d.project_id::text,
             (w.archived_at IS NOT NULL OR w.deleted_at IS NOT NULL) AS work_ended
      FROM drafts d
      LEFT JOIN works w ON w.id = d.work_id
      WHERE d.id = ${draft}`);
    if (!owner) return [];
    const origin = owner.project_id;
    const workEnded = owner.work_ended;
    const access = await scopeAccess(db, origin, actor);
    if (!access.size) return [];
    const projects = sql.join(
      [...access.keys()].map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const lists = await tx.execute<{ list_id: string; project_id: ProjectId }>(sql`
      SELECT id::text AS list_id, project_id::text FROM tree_lists
      WHERE project_id IN (${projects})
      ${requestedList ? sql`AND id::text = ${requestedList}` : sql``}`);
    if (!lists.length) return [];
    const ids = sql.join(
      lists.map(({ list_id }) => sql`${list_id}::uuid`),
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
    return lists.map(({ list_id, project_id }) => {
      const scope = access.get(project_id) as ScopeAccess;
      const pendingDocumentCount = byList.get(list_id)?.documents ?? 0;
      const pendingFolderCount = byList.get(list_id)?.folders ?? 0;
      return {
        ...scope,
        canApply: workEnded ? false : scope.canApply,
        canDiscard: workEnded ? false : scope.canDiscard,
        listId: list_id,
        targetSpaceId: project_id,
        pendingDocumentCount,
        pendingFolderCount,
      };
    });
  };
}
