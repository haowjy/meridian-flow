import type { DraftId, UserId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import {
  discardDraft,
  pendingRecords,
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
  deps: { treeLists: Pick<TreeListStore, "submit"> },
  input: DiscardSelection & {
    draftId: DraftId;
    list: DraftTreeList;
    userId?: UserId;
    commandId: string;
    trash?: true;
  },
) {
  const { draftId } = input;
  const by = input.userId ? userActor(input.userId) : SYSTEM_ACTOR;
  const { result } = await deps.treeLists.submit({
    lists: [input.list],
    make: ([{ writer }]) => {
      const draft = writer.view({ draft: draftId });
      const { discarded, trashed, documents } = discardDraft(
        writer,
        draftId,
        by,
        input.commandId,
        selectedRecords(writer, draftId, input),
        { trash: input.trash },
      );
      const had = new Set<DocumentId>();
      for (const record of discarded) {
        had.add(record.node as DocumentId);
        for (const id of draft.trash.find((entry) => entry.id === record.id)?.cascade ?? [])
          had.add(id as DocumentId);
      }
      return { had, trashed, documents: documents as DocumentId[] };
    },
  });
  return result;
}
