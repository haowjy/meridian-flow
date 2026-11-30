import type { DraftId, UserId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import {
  discardDraft,
  pendingRecords,
  recordsOfItem,
  replayView,
  SYSTEM_ACTOR,
  userActor,
} from "@meridian/project-tree";
import type { LoroDoc } from "loro-crdt";
import type { TreeList, TreeListStore } from "../../context/ports/tree-list-store.js";

export type DiscardSelection = {
  documents?: readonly string[];
  records?: readonly string[];
};

function selectedRecords(doc: LoroDoc, draftId: DraftId, selection: DiscardSelection) {
  const pending = pendingRecords(doc, draftId);
  const draft = selection.documents ? replayView(doc, { draft: draftId }) : null;
  return {
    pending,
    only:
      selection.documents && draft
        ? [
            ...new Set(
              selection.documents.flatMap((id) =>
                recordsOfItem(draft, pending, id).map((record) => record.id),
              ),
            ),
          ]
        : selection.records,
  };
}

export function hasDiscardableRecords(doc: LoroDoc, draftId: DraftId, selection: DiscardSelection) {
  const { pending, only } = selectedRecords(doc, draftId, selection);
  return only ? pending.some((record) => only.includes(record.id)) : pending.length > 0;
}

export async function discardTreeRecords(
  deps: { treeLists: Pick<TreeListStore, "submit"> },
  input: DiscardSelection & {
    draftId: DraftId;
    lists: readonly TreeList[];
    userId?: UserId;
    commandId: string;
    trash?: boolean;
  },
): Promise<{ had: Set<DocumentId>; trashed: string[] }> {
  const had = new Set<DocumentId>();
  if (input.lists.length === 0) return { had, trashed: [] };
  const trashed: string[] = [];
  const by = input.userId ? userActor(input.userId) : SYSTEM_ACTOR;
  const { result } = await deps.treeLists.submit({
    lists: input.lists,
    make: (copies) =>
      copies.flatMap(({ writer }) => {
        const { pending, only } = selectedRecords(writer.doc, input.draftId, input);
        const draft = writer.view({ draft: input.draftId });
        const done = discardDraft(writer, input.draftId, by, input.commandId, only, {
          trash: input.trash === true,
        });
        const discarded = new Set(done.discarded);
        trashed.push(...done.trashed);
        return pending
          .filter((record) => discarded.has(record.id))
          .map((record) => ({
            record,
            covered: draft.trash.find((entry) => entry.id === record.id)?.cascade ?? [],
          }));
      }),
  });
  for (const { record, covered } of result) {
    had.add(record.node as DocumentId);
    for (const id of covered) had.add(id as DocumentId);
  }
  return { had, trashed };
}
