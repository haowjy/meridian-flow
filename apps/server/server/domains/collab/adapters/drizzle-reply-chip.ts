import type { CommandId, ThreadId, TurnId } from "@meridian/contracts";
import type { TurnDraftState, TurnReceiptChip } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { treeEditReceipts } from "@meridian/database/schema";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import {
  draftedFates,
  LIVE,
  newestDrafted,
  settledRecords,
  undoReports,
} from "@meridian/project-tree";
import { and, eq, isNotNull } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { TreeList, TreeListStore } from "../../tree/index.js";
import { treeListsOfNodes } from "./drizzle-draft-tree-lists.js";
import {
  hasCompactedReplyParts,
  replyParts,
  replyTextState,
  replyTreeParts,
  replyUndoCommand,
} from "./drizzle-reply-receipts.js";

export function createReplyReceiptChip(deps: {
  db: Database;
  treeLists: Pick<TreeListStore, "read">;
  rooms: Pick<DocumentRooms<DrizzleDb>, "read">;
}) {
  const db = () => currentDrizzleDb(deps.db);

  async function draftStates(
    threadId: ThreadId,
    turnId: TurnId,
    redo: CommandId | null,
  ): Promise<Record<string, TurnDraftState>> {
    const undoneHere = (command: string) => redo !== null && command.startsWith(`${redo}_`);
    const receipts = await db()
      .select({ records: treeEditReceipts.records })
      .from(treeEditReceipts)
      .where(
        and(
          eq(treeEditReceipts.threadId, threadId),
          eq(treeEditReceipts.turnId, turnId),
          eq(treeEditReceipts.kind, "write"),
          isNotNull(treeEditReceipts.draftId),
        ),
      );
    const entries = receipts.flatMap(({ records }) => records);
    const listOf = await treeListsOfNodes(
      deps.db,
      entries.map(({ node }) => node),
    );
    const byList = new Map<string, { list: TreeList; entries: typeof entries }>();
    for (const entry of entries) {
      const list = listOf.get(entry.node);
      if (!list) continue;
      const key = JSON.stringify(list);
      const group = byList.get(key) ?? { list, entries: [] };
      group.entries.push(entry);
      byList.set(key, group);
    }
    const entriesWithFate = (
      await Promise.all(
        [...byList.values()].map(({ list, entries }) =>
          deps.treeLists.read({
            lists: [list],
            view: ([
              {
                writer: { doc },
              },
            ]) => {
              const ids = entries.map(({ record }) => record);
              const settled = settledRecords(doc);
              const newest = newestDrafted(doc, ids);
              const fates = draftedFates(doc, ids);
              return entries.map(({ record, node }) => ({
                node,
                fate: fates.get(record),
                command: settled.get(newest.get(record)?.id ?? record)?.command,
              }));
            },
          }),
        ),
      )
    ).flat();
    const states: Record<string, TurnDraftState> = {};
    const rank = { discarded: 0, undone: 1, applied: 2, pending: 3 } as const;
    for (const { node, fate, command } of entriesWithFate) {
      const undone = command && undoneHere(command);
      const state =
        fate === "applied" || fate === "pending" ? fate : undone ? "undone" : "discarded";
      const was = states[node];
      if (!was || rank[state] > rank[was as keyof typeof rank]) states[node] = state;
    }
    return states;
  }

  return async (thread: ThreadId, turn: TurnId): Promise<TurnReceiptChip | null> => {
    const redo = await replyUndoCommand(db(), turn);
    const drafts = await draftStates(thread, turn, redo);
    if (redo) return { control: "view_change", undone: true, redo, drafts };

    const parts = await replyParts(db(), thread, turn);
    const text = await replyTextState(deps.rooms, parts);
    if (Object.values(drafts).includes("pending") || text.undoable)
      return { control: "undo", drafts };

    const live = (await replyTreeParts(db(), { thread, turn })).filter((part) => !part.draftId);
    const lists = await treeListsOfNodes(
      db(),
      live.map(({ nodeId }) => nodeId),
    );
    for (const part of live) {
      const list = lists.get(part.nodeId);
      if (!list) continue;
      const stands = await deps.treeLists.read({
        lists: [list],
        view: ([{ writer }]) =>
          [
            ...undoReports(
              writer,
              part.records.toReversed().map(({ record }) => ({
                id: record,
                view: LIVE,
              })),
            ).values(),
          ].some(({ answer }) => answer === "undoes"),
      });
      if (stands) return { control: "undo", drafts };
    }
    const compacted = text.compacted || (await hasCompactedReplyParts(db(), thread, turn));
    if (compacted) return { control: "view_change", compacted: true, drafts };
    return parts.length || live.length || Object.keys(drafts).length
      ? { control: "view_change", drafts }
      : null;
  };
}
