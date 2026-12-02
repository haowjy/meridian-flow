import type { DraftId } from "@meridian/contracts";
import { type Database, treeEditReceiptNodes, treeEditReceipts } from "@meridian/database";
import { drafts } from "@meridian/database/schema";
import { and, eq, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import {
  LIVE_TREE,
  loadDocumentAddresses,
  loadFolderAddresses,
  placedNodesSql,
  type TreeView,
} from "../../tree/index.js";
import {
  type TreePlace,
  type TurnLiveLineageDocumentStore,
  treePlaceKey,
} from "../domain/turn-live-lineage.js";
import {
  readTurnEditTargets,
  readTurnFolderTargets,
  readTurnTreeTargets,
  receiptDraftExists,
} from "./drizzle-turn-edit-targets.js";

export function createDrizzleTurnLiveLineageStore(db: Database): TurnLiveLineageDocumentStore {
  return {
    async listEditedDocumentIdsForTurn(threadId, turnId) {
      const tx = currentDrizzleDb(db);
      return readTurnTreeTargets(
        tx,
        { threadId, turnId },
        await readTurnEditTargets(tx, { threadId, turnId }),
      );
    },
    async placesOf(kind, nodes) {
      const out = new Map<string, TreePlace>();
      const byView = new Map<DraftId | null, string[]>();
      for (const { nodeId, draft } of nodes) {
        const ids = byView.get(draft);
        if (ids) ids.push(nodeId);
        else byView.set(draft, [nodeId]);
      }
      await Promise.all(
        [...byView].map(async ([draft, ids]) => {
          const view: TreeView = draft ? { kind: "draft", draftId: draft } : LIVE_TREE;
          const [rows, addresses] = await Promise.all([
            currentDrizzleDb(db).execute<{ start: string; source: string; path: string[] }>(sql`
            WITH RECURSIVE placed AS ${placedNodesSql(view)},
            chain AS (
              SELECT p.id AS start, p.id, p.parent_id, p.rank, p.context_source_id, 0 AS depth
                FROM placed p
                WHERE p.id IN (${sql.join(
                  ids.map((id) => sql`${id}::uuid`),
                  sql`, `,
                )})
              UNION ALL
              SELECT chain.start, p.id, p.parent_id, p.rank, p.context_source_id, chain.depth + 1
                FROM placed p JOIN chain ON p.id = chain.parent_id
            )
            SELECT start::text AS start, min(context_source_id::text) AS source,
              array_agg(rank || ' ' || id::text ORDER BY depth DESC) AS path
            FROM chain GROUP BY start`),
            kind === "folder"
              ? loadFolderAddresses(db, ids, view)
              : loadDocumentAddresses(db, { ids }, view),
          ]);
          const byId = new Map<string, { uri: string; deleted: boolean }>(
            addresses.map((address) => [
              "folderId" in address ? address.folderId : address.documentId,
              address,
            ]),
          );
          for (const row of rows) {
            const address = byId.get(row.start);
            if (address)
              out.set(treePlaceKey({ nodeId: row.start, draft }), {
                placement: [row.source, ...row.path],
                uri: address.uri,
                deleted: address.deleted,
              });
          }
        }),
      );
      return out;
    },
    listFolderTargetsForTurn: (threadId, turnId) =>
      readTurnFolderTargets(currentDrizzleDb(db), { threadId, turnId }),
    async listTreeAddressesForTurn(threadId, turnId) {
      return currentDrizzleDb(db)
        .select({
          nodeId: treeEditReceiptNodes.nodeId,
          draft: drafts.id,
          at: sql<
            string | null
          >`coalesce(${treeEditReceiptNodes.afterAt}, ${treeEditReceiptNodes.beforeAt}, ${treeEditReceipts.shownAt})`,
        })
        .from(treeEditReceipts)
        .innerJoin(treeEditReceiptNodes, eq(treeEditReceiptNodes.receiptId, treeEditReceipts.id))
        .leftJoin(drafts, eq(drafts.id, treeEditReceipts.draftId))
        .where(
          and(
            eq(treeEditReceipts.threadId, threadId),
            eq(treeEditReceipts.turnId, turnId),
            eq(treeEditReceipts.kind, "write"),
            receiptDraftExists,
          ),
        )
        .orderBy(treeEditReceipts.seq, treeEditReceiptNodes.wId);
    },
  };
}
