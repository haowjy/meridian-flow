import type { DraftId, UserId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import {
  pendingRecords,
  planDiscard,
  recordsOfItem,
  SYSTEM_ACTOR,
  type TreeWriter,
  userActor,
} from "@meridian/project-tree";
import type { TreeListStore } from "../../tree/index.js";
import type { DraftTreeList } from "./drizzle-draft-tree-lists.js";

export type DiscardSelection = {
  documents?: readonly string[];
  records?: readonly string[];
};

function selectedRecords(writer: TreeWriter, draftId: DraftId, selection: DiscardSelection) {
  if (!selection.documents) return selection.records;
  const pending = pendingRecords(writer.doc, draftId);
  const draft = writer.view({ draft: draftId });
  return [
    ...new Set(
      selection.documents.flatMap((id) =>
        recordsOfItem(draft, pending, id).map((record) => record.id),
      ),
    ),
  ];
}

export async function discardTreeRecords(
  deps: { treeLists: Pick<TreeListStore, "read" | "submit"> },
  input: DiscardSelection & {
    draftId: DraftId;
    list: DraftTreeList;
    userId?: UserId;
    commandId: string;
    beforeTrash?: (documentId: DocumentId) => Promise<void>;
  },
): Promise<{ had: Set<DocumentId>; trashed: string[] }> {
  const { draftId, beforeTrash } = input;
  const by = input.userId ? userActor(input.userId) : SYSTEM_ACTOR;
  const plan = (writer: TreeWriter) =>
    planDiscard(writer, draftId, selectedRecords(writer, draftId, input), {
      trash: beforeTrash !== undefined,
    });
  const prepared = beforeTrash
    ? await deps.treeLists.read({ lists: [input.list], view: ([{ writer }]) => plan(writer) })
    : null;
  if (prepared && beforeTrash)
    for (const id of prepared.createdDocuments) await beforeTrash(id as DocumentId);
  const { result } = await deps.treeLists.submit({
    lists: [input.list],
    make: ([{ writer }]) => {
      const discard = prepared ?? plan(writer);
      const draft = writer.view({ draft: draftId });
      const { trashed } = discard.commit(writer, by, input.commandId);
      const had = new Set<DocumentId>();
      for (const record of discard.discarded) {
        had.add(record.node as DocumentId);
        for (const id of draft.trash.find((entry) => entry.id === record.id)?.cascade ?? [])
          had.add(id as DocumentId);
      }
      return { had, trashed };
    },
  });
  return result;
}
