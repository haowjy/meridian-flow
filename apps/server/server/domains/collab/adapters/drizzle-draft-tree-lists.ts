import type { DraftId } from "@meridian/contracts";
import type { TreeSaw } from "@meridian/contracts/drafts";
import { docVersion, encodeDocVersion } from "@meridian/document-model";
import { pendingRecords } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDb,
  requireWriteKeys,
} from "../../../shared/drizzle-transaction.js";
import { accountTreeDraftProjects } from "../../../shared/write-key-owners.js";
import {
  type TreeList,
  type TreeListStore,
  writeKeysForLists,
} from "../../context/ports/tree-list-store.js";

export const treeCommand = (commandId: string, draft: DraftId) => `${commandId}_${draft}`;

export async function treeListsOfDraft(db: DrizzleDb, draftId: DraftId): Promise<TreeList[]> {
  const [row] = await currentDrizzleDb(db).execute<{ project_id: string; user_id: string }>(sql`
    SELECT b.project_id::text AS project_id, p.user_id::text AS user_id
    FROM drafts b JOIN projects p ON p.id = b.project_id WHERE b.id = ${draftId}`);
  if (!row) return [];
  return [
    { kind: "project", projectId: row.project_id },
    { kind: "account", userId: row.user_id },
  ];
}

export async function planDraftDisposal(
  db: DrizzleDb,
  tree: Pick<TreeListStore, "read">,
  draftIds: readonly DraftId[],
): Promise<Map<DraftId, TreeList[]>> {
  if (draftIds.length === 0) return new Map();
  const lists = await treeListsOfDraft(db, draftIds[0]);
  const listByDraft = await tree.read({
    lists,
    view: (copies) =>
      new Map(
        draftIds.map((draft) => [
          draft,
          lists.filter((_, i) => pendingRecords(copies[i].writer.doc, draft).length),
        ]),
      ),
  });
  const owners = await currentDrizzleDb(db).execute<{ user_id: string }>(sql`
    SELECT DISTINCT d.user_id::text AS user_id
    FROM document_forks f JOIN documents d ON d.id = f.document_id
    WHERE f.draft_id IN (${sql.join(
      draftIds.map((id) => sql`${id}`),
      sql`, `,
    )})
      AND d.user_id IS NOT NULL`);
  const keys = writeKeysForLists([...listByDraft.values()].flat());
  requireWriteKeys({
    projects: [...keys.projects, ...(await accountTreeDraftProjects(db, keys.accounts))],
    accounts: [...keys.accounts, ...owners.map((row) => row.user_id)],
  });
  return listByDraft;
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
 * The cut a review list is drawn at: each of the draft's lists, its id and version vector
 * as the list stands. Read before the rows, at READ COMMITTED: the copy is never ahead of what
 * committed and rows read after it are at least as new, so the only error is a record the cut
 * misses, which stays pending. A REPEATABLE READ snapshot would let the copy run ahead of rows.
 */
export async function treeCutOf(
  db: DrizzleDb,
  treeLists: Pick<TreeListStore, "read">,
  draftId: DraftId,
): Promise<TreeSaw> {
  const lists = await treeListsOfDraft(db, draftId);
  if (lists.length === 0) return {};
  return treeLists.read({
    lists,
    view: (ends) =>
      Object.fromEntries(
        ends.map((end, at) => [
          (lists[at] as TreeList).kind,
          {
            list: end.list,
            vector: Buffer.from(encodeDocVersion(docVersion(end.writer.doc))).toString("base64"),
          },
        ]),
      ),
  });
}
