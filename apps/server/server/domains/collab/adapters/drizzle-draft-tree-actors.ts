import type { DraftId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { pendingRecords, readActor, recordsOfItem } from "@meridian/project-tree";
import type { TreeList, TreeListStore } from "../../tree/index.js";
import { treeListsOfNodes } from "./drizzle-draft-tree-lists.js";

export function createDrizzleDraftTreeActors(db: Database, treeLists: Pick<TreeListStore, "read">) {
  return async function treeActors(
    draftId: DraftId,
    documentIds: readonly DocumentId[],
  ): Promise<ReadonlyMap<DocumentId, readonly string[]>> {
    const lists = await treeListsOfNodes(db, documentIds);
    const groups = new Map<string, { list: TreeList; documents: DocumentId[] }>();
    for (const id of documentIds) {
      const list = lists.get(id);
      if (!list) continue;
      const key = JSON.stringify(list);
      const group = groups.get(key) ?? { list, documents: [] };
      group.documents.push(id);
      groups.set(key, group);
    }
    const entries = await Promise.all(
      [...groups.values()].map(({ list, documents }) =>
        treeLists.read({
          lists: [list],
          view: ([{ writer }]) => {
            const pending = pendingRecords(writer.doc, draftId);
            const projection = writer.view({ draft: draftId });
            return documents.flatMap((id) => {
              const chats = new Set<string>();
              for (const record of recordsOfItem(projection, pending, id).reverse()) {
                const who = readActor(record.actor);
                if (who.kind === "agent" && who.threadId) chats.add(who.threadId);
              }
              return chats.size ? [[id, [...chats]] as const] : [];
            });
          },
        }),
      ),
    );
    return new Map(entries.flat());
  };
}
