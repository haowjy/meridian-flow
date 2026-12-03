import type { DraftId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { pendingRecords, readActor, recordsOfItem } from "@meridian/project-tree";
import type { TreeListStore } from "../../tree/index.js";
import { treeListOfDraft } from "./drizzle-draft-tree-lists.js";

export function createDrizzleDraftTreeActors(db: Database, treeLists: Pick<TreeListStore, "read">) {
  return async function treeActors(
    draftId: DraftId,
    documentIds?: readonly DocumentId[],
  ): Promise<ReadonlyMap<DocumentId, readonly string[]>> {
    const list = await treeListOfDraft(db, draftId);
    if (!list) return new Map();
    const { pending, projection } = await treeLists.read({
      lists: [list],
      view: ([{ writer }]) => ({
        pending: pendingRecords(writer.doc, draftId),
        projection: writer.view({ draft: draftId }),
      }),
    });
    const candidates = documentIds ?? ([...new Set(pending.map((r) => r.node))] as DocumentId[]);
    const actors = new Map<DocumentId, string[]>();
    for (const documentId of candidates) {
      const chats: string[] = [];
      const records = recordsOfItem(projection, pending, documentId);
      for (const record of records.reverse()) {
        const who = readActor(record.actor);
        if (who.kind === "agent" && who.threadId && !chats.includes(who.threadId))
          chats.push(who.threadId);
      }
      if (chats.length) actors.set(documentId, chats);
    }
    return actors;
  };
}
