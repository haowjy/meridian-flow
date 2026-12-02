import type { DraftId } from "@meridian/contracts";
import type { TreeSaw } from "@meridian/contracts/drafts";
import { docVersion, encodeDocVersion } from "@meridian/document-model";
import { pendingRecords } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { TreeList, TreeListStore } from "../../tree/index.js";

export type DraftTreeList = Extract<TreeList, { kind: "project" }>;

export const treeCommand = (commandId: string, draft: DraftId) => `${commandId}_${draft}`;

export async function treeListOfDraft(
  db: DrizzleDb,
  draftId: DraftId,
): Promise<DraftTreeList | null> {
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
  const [row] = await currentDrizzleDb(db).execute<{
    project_id: string | null;
    user_id: string | null;
  }>(sql`
    SELECT p.id::text AS project_id, u.id::text AS user_id
    FROM tree_node_ids n
      LEFT JOIN projects p ON p.tree_list_id = n.list_id
      LEFT JOIN users u ON u.tree_list_id = n.list_id
    WHERE n.id = ${nodeId}::uuid`);
  if (row?.project_id) return { kind: "project", projectId: row.project_id };
  if (row?.user_id) return { kind: "account", userId: row.user_id };
  return null;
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
  }>(sql`
    SELECT n.id::text AS id, p.id::text AS project_id, u.id::text AS user_id
    FROM tree_node_ids n
      LEFT JOIN projects p ON p.tree_list_id = n.list_id
      LEFT JOIN users u ON u.tree_list_id = n.list_id
    WHERE n.id IN (${sql.join(
      nodeIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  return new Map(
    rows.flatMap((row): [string, TreeList][] =>
      row.project_id
        ? [[row.id, { kind: "project", projectId: row.project_id }]]
        : row.user_id
          ? [[row.id, { kind: "account", userId: row.user_id }]]
          : [],
    ),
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
): Promise<TreeSaw> {
  const list = await treeListOfDraft(db, draftId);
  if (!list) return null;
  return treeLists.read({
    lists: [list],
    view: ([end]) => ({
      list: end.list,
      vector: Buffer.from(encodeDocVersion(docVersion(end.writer.doc))).toString("base64"),
    }),
  });
}
