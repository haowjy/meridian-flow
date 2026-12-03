import type { DraftId } from "@meridian/contracts";
import { pendingRecords } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { TreeList, TreeListStore, TreeOwner } from "../../tree/index.js";

export type DraftTreeList = Extract<TreeOwner, { kind: "project" }>;

export const treeCommand = (commandId: string, draft: DraftId) => `${commandId}_${draft}`;

export async function planDraftDisposal(
  tree: Pick<TreeListStore, "read">,
  list: DraftTreeList,
  draftIds: readonly DraftId[],
): Promise<DraftId[]> {
  if (!draftIds.length) return [];
  return tree.read({
    lists: [list],
    view: ([{ writer }]) =>
      draftIds.filter((draft) => pendingRecords(writer.doc, draft).length > 0),
  });
}

export async function treeListOfNode(db: DrizzleDb, nodeId: string): Promise<TreeList | null> {
  return (await treeListsOfNodes(db, [nodeId])).get(nodeId) ?? null;
}

export async function treeListsOfNodes(
  db: DrizzleDb,
  nodeIds: readonly string[],
): Promise<Map<string, TreeList>> {
  const locations = await treeListLocationsOfNodes(db, nodeIds);
  return new Map([...locations].map(([node, { list }]) => [node, list]));
}

export type TreeListLocation = { id: string; list: TreeList };

export async function treeListLocationsOfNodes(
  db: DrizzleDb,
  nodeIds: readonly string[],
): Promise<Map<string, TreeListLocation>> {
  if (nodeIds.length === 0) return new Map();
  const rows = await currentDrizzleDb(db).execute<{
    node: string;
    id: string;
    project_id: string | null;
    user_id: string | null;
    work_id: string | null;
    root_thread_id: string | null;
  }>(sql`
    SELECT n.id::text AS node, l.id::text AS id,
      coalesce(l.project_id, w.project_id, t.project_id)::text AS project_id,
      l.user_id::text, l.work_id::text, l.root_thread_id::text
    FROM tree_node_ids n
      JOIN tree_lists l ON l.id = n.list_id
      LEFT JOIN works w ON w.id = l.work_id
      LEFT JOIN threads t ON t.id = l.root_thread_id
    WHERE n.id IN (${sql.join(
      [...new Set(nodeIds)].map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
    ORDER BY l.id`);
  const listOf = (row: (typeof rows)[number]): TreeList | null => {
    if (row.user_id) return { kind: "account", userId: row.user_id };
    const projectId = row.project_id;
    if (!projectId) return null;
    if (row.work_id) return { kind: "work-scratch", workId: row.work_id, projectId };
    if (row.root_thread_id)
      return { kind: "lineage-scratch", rootThreadId: row.root_thread_id, projectId };
    return { kind: "project", projectId };
  };
  return new Map(
    rows.flatMap((row) => {
      const list = listOf(row);
      return list ? [[row.node, { id: row.id, list }]] : [];
    }),
  );
}

export async function lockDraftForPurge(db: DrizzleDb, draftId: DraftId): Promise<void> {
  await currentDrizzleDb(db).execute(sql`SELECT id FROM drafts WHERE id = ${draftId} FOR UPDATE`);
}

export async function listsHoldingDrafts(
  db: DrizzleDb,
  draftIds: readonly DraftId[],
): Promise<DraftTreeList[]> {
  if (!draftIds.length) return [];
  const ids = sql.join(
    draftIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const rows = await currentDrizzleDb(db).execute<{ project_id: string }>(sql`
    SELECT l.project_id::text FROM tree_lists l WHERE l.project_id IS NOT NULL AND l.id IN (
      SELECT list_id FROM draft_tree_nodes WHERE draft_id IN (${ids}) AND changed
      UNION
      SELECT n.list_id FROM document_forks f JOIN tree_node_ids n ON n.id = f.document_id
      WHERE f.draft_id IN (${ids}) AND f.pending
    )`);
  return rows.map(({ project_id }) => ({ kind: "project", projectId: project_id }));
}
