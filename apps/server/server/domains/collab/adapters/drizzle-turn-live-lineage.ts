import type { DraftId, ProjectId, UserId } from "@meridian/contracts";
import { formatAddress } from "@meridian/contracts/address";
import { type Database, treeEditReceiptNodes, treeEditReceipts } from "@meridian/database";
import { drafts, threads } from "@meridian/database/schema";
import { and, eq, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import {
  contextSpaceMounts,
  LIVE_TREE,
  loadDocumentAddresses,
  loadFolderAddresses,
  placedNodesSql,
  type TreeOwner,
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
    async placesOf(threadId, kind, nodes) {
      const out = new Map<string, TreePlace>();
      const byView = new Map<DraftId | null, string[]>();
      for (const { nodeId, draft } of nodes) {
        const ids = byView.get(draft);
        if (ids) ids.push(nodeId);
        else byView.set(draft, [nodeId]);
      }
      const [thread] = await currentDrizzleDb(db)
        .select({ projectId: threads.projectId, userId: threads.createdByUserId })
        .from(threads)
        .where(eq(threads.id, threadId))
        .limit(1);
      let mountAliasBySpace: Map<string, string> | null = null;
      const mountAliasOf = async (targetSpaceId: string): Promise<string | undefined> => {
        if (!thread) return undefined;
        if (!mountAliasBySpace) {
          const mounts = await contextSpaceMounts(
            db,
            thread.projectId as ProjectId,
            thread.userId as UserId,
          );
          mountAliasBySpace = new Map(mounts.map((mount) => [mount.targetSpaceId, mount.alias]));
        }
        return mountAliasBySpace.get(targetSpaceId);
      };
      await Promise.all(
        [...byView].map(async ([draft, ids]) => {
          const view: TreeView = draft ? { kind: "draft", draftId: draft } : LIVE_TREE;
          const [rows, addresses] = await Promise.all([
            currentDrizzleDb(db).execute<{ start: string; source: string; path: string[] }>(sql`
            WITH RECURSIVE placed AS ${placedNodesSql(view)},
            chain AS (
              SELECT p.id AS start, p.id, p.parent_id, p.rank, p.list_id, 0 AS depth
                FROM placed p
                WHERE p.id IN (${sql.join(
                  ids.map((id) => sql`${id}::uuid`),
                  sql`, `,
                )})
              UNION ALL
              SELECT chain.start, p.id, p.parent_id, p.rank, p.list_id, chain.depth + 1
                FROM placed p JOIN chain ON p.id = chain.parent_id
            )
            SELECT start::text AS start, min(list_id::text) AS source,
              array_agg(rank || ' ' || id::text ORDER BY depth DESC) AS path
            FROM chain GROUP BY start`),
            kind === "folder"
              ? loadFolderAddresses(db, ids, view)
              : loadDocumentAddresses(db, { ids }, view),
          ]);
          const byId = new Map<
            string,
            { owner: TreeOwner; path: string; uri: string; deleted: boolean }
          >(
            addresses.map((address) => [
              "folderId" in address ? address.folderId : address.documentId,
              address,
            ]),
          );
          for (const row of rows) {
            const address = byId.get(row.start);
            if (!address) continue;
            let uri = address.uri;
            if (
              thread &&
              address.owner.kind === "project" &&
              address.owner.projectId !== thread.projectId
            ) {
              const alias = await mountAliasOf(address.owner.projectId);
              if (!alias) continue;
              uri = formatAddress({ mount: { kind: "mount", alias }, path: address.path });
            }
            out.set(treePlaceKey({ nodeId: row.start, draft }), {
              placement: [row.source, ...row.path],
              uri,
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
