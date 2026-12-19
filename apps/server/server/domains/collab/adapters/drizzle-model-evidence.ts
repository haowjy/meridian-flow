import { createHash } from "node:crypto";
import type { DocumentId } from "@meridian/contracts";
import { loroRoomName } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import * as schema from "@meridian/database/schema";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDatabase,
  runIsolatedFromAmbientTransaction,
} from "../../../shared/drizzle-transaction.js";
import {
  type FrontierRooms,
  linkViewKey,
  shownLinkLineage,
} from "../../../shared/model-evidence.js";
import { spaceAccessFor } from "../../../shared/space-membership.js";
import {
  activeLineageCteBodySql,
  activeLineageSeedsSql,
  connectedAppChatSql,
} from "../../threads/index.js";
import type { ModelEvidence } from "../domain/model-evidence.js";

export function createDrizzleModelEvidence(db: DrizzleDatabase): ModelEvidence {
  const db_ = () => currentDrizzleDb(db);
  const frontiers = schema.observationFrontiers;
  const links = schema.threadShownLinks;
  const lineage = {
    async thread(threadId: ThreadId) {
      const [row] = await db_()
        .select({
          originType: schema.threads.originType,
          originTurnId: schema.threads.originTurnId,
          activeLeafTurnId: schema.threads.activeLeafTurnId,
          isConnectedAppChat: connectedAppChatSql(schema.threads.metadata),
        })
        .from(schema.threads)
        .where(eq(schema.threads.id, threadId));
      return row ?? null;
    },
    async turn(turnId: string) {
      const [row] = await db_()
        .select({ threadId: schema.turns.threadId })
        .from(schema.turns)
        .where(eq(schema.turns.id, turnId as TurnId));
      return row ?? null;
    },
  };
  // One text parameter, not one per block: a long conversation has thousands. Compared as text,
  // so a block id that is not a UUID matches nothing instead of failing the cast.
  const amongBlocks = (blockIds: readonly string[]) =>
    sql`${frontiers.sourceBlockId}::text = ANY(string_to_array(${blockIds.join(",")}, ','))`;

  const ofDocuments = (documentIds: readonly string[]) => {
    const ids = documentIds.join(",");
    const lives = documentIds.map((documentId) => loroRoomName({ kind: "live", documentId }));
    return sql`(${frontiers.roomKey} = ANY(string_to_array(${lives.join(",")}, ','))
      OR (${frontiers.roomKey} LIKE 'fork:%'
        AND split_part(${frontiers.roomKey}, ':', 3) = ANY(string_to_array(${ids}, ','))))`;
  };
  const inRooms = (rooms: FrontierRooms) =>
    "room" in rooms
      ? eq(frontiers.roomKey, rooms.room)
      : "rooms" in rooms
        ? inArray(frontiers.roomKey, [...rooms.rooms])
        : "documentIds" in rooms
          ? ofDocuments(rooms.documentIds)
          : ofDocuments([rooms.documentId]);

  return {
    async resultStored(evidence) {
      const owner = {
        projectId: evidence.projectId,
        threadId: evidence.threadId as ThreadId,
      };
      if (evidence.frontiers.length > 0) {
        // Delete only the exact (source_block_id, room_key) pairs being written so a post-settlement
        // instructions write never wipes document frontiers recorded inside modelEdits().run().
        const pairs = evidence.frontiers.map(({ blockId, frontier }) =>
          and(eq(frontiers.sourceBlockId, blockId as never), eq(frontiers.roomKey, frontier.room)),
        );
        await db_()
          .delete(frontiers)
          .where(or(...pairs));
        await db_()
          .insert(frontiers)
          .values(
            evidence.frontiers.map(({ blockId, frontier }) => ({
              ...owner,
              sourceBlockId: blockId as never,
              roomKey: frontier.room,
              snapshot: Buffer.from(frontier.snapshot),
            })),
          );
      }
      for (const showing of evidence.shown) {
        if (showing.links.length === 0) continue;
        const view = linkViewKey(showing.view);
        // One row per key and turn; a repeated key in one call would make ON CONFLICT touch a row twice.
        const unique = new Map(showing.links.map((link) => [`${link.ref}\0${link.address}`, link]));
        await db_()
          .insert(links)
          .values(
            [...unique.values()].map((link) => ({
              projectId: evidence.projectId,
              threadId: evidence.threadId as ThreadId,
              documentId: showing.documentId as DocumentId,
              ref: link.ref,
              address: link.address,
              holderUri: showing.holderUri,
              view,
              showingDigest: showingDigest(link.ref, link.address, showing.holderUri, view),
              turnId: evidence.turnId as TurnId,
            })),
          )
          .onConflictDoUpdate({
            target: [links.threadId, links.documentId, links.showingDigest, links.turnId],
            set: { seq: sql`excluded.seq` },
            setWhere: sql`excluded.seq > ${links.seq}
              AND excluded.ref = ${links.ref} AND excluded.address = ${links.address}
              AND excluded.holder_uri = ${links.holderUri} AND excluded.view = ${links.view}`,
          });
      }
    },

    async frontiersIn(rooms, blockIds) {
      if (blockIds.length === 0) return [];
      if ("rooms" in rooms && rooms.rooms.length === 0) return [];
      if ("documentIds" in rooms && rooms.documentIds.length === 0) return [];
      const rows = await runIsolatedFromAmbientTransaction(db, () =>
        db_()
          .select({
            blockId: frontiers.sourceBlockId,
            recordedSeq: frontiers.recordedSeq,
            snapshot: frontiers.snapshot,
            roomKey: frontiers.roomKey,
          })
          .from(frontiers)
          .where(and(inRooms(rooms), amongBlocks(blockIds)))
          .orderBy(frontiers.recordedSeq),
      );
      return rows.map((row) => ({
        blockId: row.blockId,
        recordedSeq: Number(row.recordedSeq),
        snapshot: new Uint8Array(row.snapshot),
        roomKey: row.roomKey,
      }));
    },

    async frontiersByThread(rooms, threadId) {
      if ("rooms" in rooms && rooms.rooms.length === 0) return [];
      if ("documentIds" in rooms && rooms.documentIds.length === 0) return [];
      const rows = await runIsolatedFromAmbientTransaction(db, async () => {
        const result = await db_().execute(sql`
          SELECT source_block_id, recorded_seq, snapshot, room_key FROM (
            SELECT source_block_id, recorded_seq, snapshot, room_key,
              ROW_NUMBER() OVER (PARTITION BY room_key ORDER BY recorded_seq DESC) AS rn
            FROM ${frontiers}
            WHERE thread_id = ${threadId} AND ${inRooms(rooms)}
          ) ranked
          WHERE rn <= 64
          ORDER BY recorded_seq ASC`);
        return result as unknown as Array<{
          source_block_id: string;
          recorded_seq: string | number;
          snapshot: Uint8Array;
          room_key: string;
        }>;
      });
      return rows.map((row) => ({
        blockId: row.source_block_id,
        recordedSeq: Number(row.recorded_seq),
        snapshot: new Uint8Array(row.snapshot),
        roomKey: row.room_key,
      }));
    },

    async forDocument(threadId, documentId) {
      const head = await lineage.thread(threadId as ThreadId);
      if (!head) return [];
      type ShownLinkRow = {
        ref: string;
        address: string;
        holder_uri: string;
        view: string;
        seq: string | number;
      };
      let rows: ShownLinkRow[];
      if (head.isConnectedAppChat) {
        rows = (await db_().execute(sql`
          SELECT ref, address, holder_uri, view, seq FROM (
            SELECT DISTINCT ON (l.ref, l.address, l.holder_uri, l.view)
              l.ref, l.address, l.holder_uri, l.view, l.seq
            FROM ${links} l
            WHERE l.thread_id = ${threadId}
              AND l.document_id = ${documentId}
            ORDER BY l.ref, l.address, l.holder_uri, l.view, l.seq DESC
          ) latest
          ORDER BY seq`)) as unknown as ShownLinkRow[];
      } else {
        const segments = await shownLinkLineage(threadId as ThreadId, lineage);
        const leafIds = segments
          .map((segment) => segment.leafTurnId)
          .filter((id): id is TurnId => id !== null);
        if (leafIds.length === 0) return [];
        rows = (await db_().execute(sql`
          WITH RECURSIVE ${activeLineageCteBodySql(activeLineageSeedsSql(leafIds))}
          SELECT ref, address, holder_uri, view, seq FROM (
            SELECT DISTINCT ON (l.ref, l.address, l.holder_uri, l.view)
              l.ref, l.address, l.holder_uri, l.view, l.seq
            FROM ${links} l
            JOIN active_lineage al ON al.id = l.turn_id
            WHERE l.document_id = ${documentId}
            ORDER BY l.ref, l.address, l.holder_uri, l.view, l.seq DESC
          ) latest
          ORDER BY seq`)) as unknown as ShownLinkRow[];
      }
      return rows.map((row) => ({
        ref: row.ref,
        address: row.address,
        holderUri: row.holder_uri,
        view: row.view,
        at: Number(row.seq),
      }));
    },

    async forgetThreads(threadIds) {
      if (threadIds.length === 0) return;
      await db_()
        .delete(frontiers)
        .where(inArray(frontiers.threadId, [...threadIds]));
      await db_()
        .delete(links)
        .where(inArray(links.threadId, [...threadIds]));
      await db_()
        .delete(schema.commands)
        .where(inArray(schema.commands.threadId, [...threadIds]));
    },

    async forgetFrontiers(rooms) {
      if ("room" in rooms) {
        await db_().delete(frontiers).where(inRooms(rooms));
        return;
      }
      if (rooms.documentIds.length === 0) return;
      const accountProjects = db_()
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(spaceAccessFor(rooms.accountId));
      await db_()
        .delete(frontiers)
        .where(and(inArray(frontiers.projectId, accountProjects), ofDocuments(rooms.documentIds)));
    },
  };
}

function showingDigest(ref: string, address: string, holderUri: string, view: string): string {
  return createHash("sha256")
    .update(JSON.stringify([ref, address, holderUri, view]))
    .digest("hex");
}
