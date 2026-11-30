import { documents } from "@meridian/database/schema";
import { eq, inArray, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "./drizzle-transaction.js";
import type { WriteKeys } from "./write-keys.js";

export function keysForOwner({
  projectId,
  userId,
}: {
  projectId: string | null;
  userId: string | null;
}): WriteKeys {
  if (projectId) return { projects: [projectId] };
  if (userId) return { accounts: [userId] };
  throw new Error("Document has no owner");
}

export async function documentWriteKeys(
  db: DrizzleDb,
  ids: string | readonly string[],
): Promise<WriteKeys> {
  if (ids.length === 0) return {};
  const owners = await currentDrizzleDb(db)
    .select({ projectId: documents.projectId, userId: documents.userId })
    .from(documents)
    .where(typeof ids === "string" ? eq(documents.id, ids) : inArray(documents.id, ids));
  return {
    projects: owners.flatMap(({ projectId }) => (projectId ? [projectId] : [])),
    accounts: owners.flatMap(({ projectId, userId }) => (!projectId && userId ? [userId] : [])),
  };
}

export async function accountTreeDraftProjects(
  db: DrizzleDb,
  accounts: readonly string[],
): Promise<string[]> {
  if (!accounts.length) return [];
  const users = sql.join(
    [...new Set(accounts)].map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const rows = await currentDrizzleDb(db).execute<{ project_id: string }>(sql`
    SELECT DISTINCT b.project_id
    FROM (
      SELECT n.draft_id
      FROM users u JOIN draft_tree_nodes n ON n.list_id = u.tree_list_id
      WHERE u.id IN (${users})
      UNION
      SELECT f.draft_id
      FROM documents d JOIN document_forks f ON f.document_id = d.id
      WHERE d.user_id IN (${users}) AND f.pending
    ) pending
    JOIN drafts b ON b.id = pending.draft_id`);
  return rows.map((row) => row.project_id);
}
