import type { DraftId } from "@meridian/contracts";
import type { TreeSaw } from "@meridian/contracts/drafts";
import { docVersion, encodeDocVersion } from "@meridian/document-model";
import { pendingRecords } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";
import {
  type TreeList,
  type TreeListStore,
  type TreeOwner,
  treeListById,
} from "../../tree/index.js";

export type DraftTreeList = TreeOwner;

export const treeCommand = (commandId: string, draft: DraftId) => `${commandId}_${draft}`;

export async function treeListOfDraft(
  db: DrizzleDb,
  draftId: DraftId,
): Promise<Extract<DraftTreeList, { kind: "project" }> | null> {
  const [row] = await currentDrizzleDb(db).execute<{ project_id: string }>(sql`
    SELECT project_id::text FROM drafts WHERE id = ${draftId}`);
  return row ? { kind: "project", projectId: row.project_id } : null;
}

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
  if (nodeIds.length === 0) return new Map();
  const rows = await currentDrizzleDb(db).execute<{
    id: string;
    project_id: string | null;
    user_id: string | null;
    work_id: string | null;
    root_thread_id: string | null;
  }>(sql`
    SELECT n.id::text AS id, coalesce(l.project_id, w.project_id, t.project_id)::text AS project_id,
      l.user_id::text, l.work_id::text, l.root_thread_id::text
    FROM tree_node_ids n
      JOIN tree_lists l ON l.id = n.list_id
      LEFT JOIN works w ON w.id = l.work_id
      LEFT JOIN threads t ON t.id = l.root_thread_id
    WHERE n.id IN (${sql.join(
      nodeIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  return new Map(
    rows.flatMap((row): [string, TreeList][] => {
      if (row.user_id) return [[row.id, { kind: "account", userId: row.user_id }]];
      const projectId = row.project_id;
      if (!projectId) return [];
      if (row.work_id) return [[row.id, { kind: "work-scratch", workId: row.work_id, projectId }]];
      if (row.root_thread_id)
        return [[row.id, { kind: "lineage-scratch", rootThreadId: row.root_thread_id, projectId }]];
      return [[row.id, { kind: "project", projectId }]];
    }),
  );
}

/**
 * Read the project's list before the review rows, at READ COMMITTED: the copy is never ahead
 * of what committed and rows read after it are at least as new, so the only error is a record the cut
 * misses, which stays pending. A REPEATABLE READ snapshot would let the copy run ahead of rows.
 */
export async function treeCutOf(
  db: DrizzleDb,
  treeLists: Pick<TreeListStore, "read">,
  draftId: DraftId,
  scope?: DraftTreeList,
): Promise<TreeSaw> {
  const list = scope ?? (await treeListOfDraft(db, draftId));
  if (!list) return null;
  return treeLists.read({
    lists: [list],
    view: ([end]) => ({
      list: end.list,
      vector: Buffer.from(encodeDocVersion(docVersion(end.writer.doc))).toString("base64"),
    }),
  });
}

export async function lockDraftForPurge(db: DrizzleDb, draftId: DraftId): Promise<void> {
  await currentDrizzleDb(db).execute(sql`SELECT id FROM drafts WHERE id = ${draftId} FOR UPDATE`);
}

export async function listsHoldingDraft(db: DrizzleDb, draftId: DraftId): Promise<DraftTreeList[]> {
  const rows = await currentDrizzleDb(db).execute<{ list_id: string }>(sql`
    SELECT DISTINCT list_id::text FROM draft_tree_nodes WHERE draft_id = ${draftId}
    UNION
    SELECT DISTINCT n.list_id::text FROM document_forks f JOIN tree_node_ids n ON n.id = f.document_id
    WHERE f.draft_id = ${draftId}`);
  return (await Promise.all(rows.map(({ list_id }) => treeListById(db, list_id)))).filter(
    (list): list is DraftTreeList => list?.kind === "project" || list?.kind === "account",
  );
}
