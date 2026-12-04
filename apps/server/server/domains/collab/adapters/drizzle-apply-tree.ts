import type { DocumentId, DraftId, UserId } from "@meridian/contracts";
import { applyDraft, LIVE, pendingRecords, recordsOfItem, userActor } from "@meridian/project-tree";
import { runAfterDrizzleCommit } from "../../../shared/drizzle-transaction.js";
import type { TreeListStore } from "../../tree/index.js";

import type { DraftTreeList } from "./drizzle-draft-tree-lists.js";

export function createApplyTreeOperations(input: {
  treeLists: Pick<TreeListStore, "submit">;
  onCommitted(documentId: DocumentId): Promise<void>;
}) {
  async function apply(click: {
    draftId: DraftId;
    userId: UserId;
    commandId: string;
    list: DraftTreeList;
    documents?: readonly DocumentId[];
  }) {
    const { draftId } = click;
    const documents = new Set<DocumentId>();
    const landed = new Set<string>();
    const trashed = new Set<string>();
    const standing = new Set<string>();
    const { result: applied } = await input.treeLists.submit({
      lists: [click.list],
      make: ([{ writer }]) => {
        const pending = pendingRecords(writer.doc, draftId);
        const nodes = click.documents ?? [...new Set(pending.map(({ node }) => node))];
        const draft = writer.view({ draft: draftId });
        const liveBefore = writer.view(LIVE);
        const recordsOf = new Map(
          nodes.map((node) => {
            if ((draft.nodes.get(node) ?? liveBefore.nodes.get(node))?.kind !== "folder")
              documents.add(node as DocumentId);
            return [node, recordsOfItem(draft, pending, node)];
          }),
        );
        const chosen = new Set(
          [...recordsOf.values()].flatMap((records) => records.map((r) => r.id)),
        );
        if (!chosen.size) {
          for (const node of nodes)
            if (liveBefore.nodes.get(node)?.trashed === false) standing.add(node);
          return false;
        }
        const { copies } = applyDraft(writer, draftId, userActor(click.userId), click.commandId, [
          ...chosen,
        ]);
        const copied = new Set(copies.map((copy) => copy.carries));
        for (const [node, records] of recordsOf)
          if (records.some((record) => copied.has(record.carries ?? record.id))) landed.add(node);
        const liveAfter = writer.view(LIVE);
        for (const node of nodes)
          if (liveAfter.nodes.get(node)?.trashed === false) standing.add(node);
        const deletes = copies.filter((copy) => copy.type === "delete");
        if (deletes.length) {
          for (const record of deletes)
            for (const id of [record.node, ...record.cascade])
              if (!liveBefore.nodes.get(id)?.trashed && liveAfter.nodes.get(id)?.trashed)
                trashed.add(id);
        }
        return true;
      },
    });
    if (applied) {
      for (const documentId of documents)
        runAfterDrizzleCommit(() => input.onCommitted(documentId));
    }
    return { landed, trashed, standing };
  }

  return { apply };
}
