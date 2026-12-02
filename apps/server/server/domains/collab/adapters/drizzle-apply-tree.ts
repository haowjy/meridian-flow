import type { CommandId, DocumentId, DraftId, UserId } from "@meridian/contracts";
import type { Database } from "@meridian/database";
import { applyCommandTrees } from "@meridian/database/schema";
import { applyDraft, LIVE, pendingRecords, recordsOfItem, userActor } from "@meridian/project-tree";
import { currentDrizzleDb, runAfterDrizzleCommit } from "../../../shared/drizzle-transaction.js";
import type { TreeJudge, TreeListStore } from "../../tree/index.js";
import type { TreeCut } from "../domain/press.js";

import type { DraftTreeList } from "./drizzle-draft-tree-lists.js";

export function createApplyTreeOperations(input: {
  db: Database;
  treeLists: Pick<TreeListStore, "submit">;
  onCommitted(documentId: DocumentId): Promise<void>;
}) {
  async function apply(click: {
    draftId: DraftId;
    userId: UserId;
    commandId: CommandId;
    treeCommand: string;
    saw: TreeCut | null | undefined;
    list: DraftTreeList;
    nodes: readonly string[];
    judge: TreeJudge;
  }): Promise<Set<string>> {
    const { draftId, nodes } = click;
    const documents = new Set<DocumentId>();
    const landed = new Set<string>();
    const { result: applied } = await input.treeLists.submit({
      lists: [click.list],
      make: ([end]) => {
        const { writer } = end;
        const saw = click.saw?.list === end.list ? click.saw.vector : undefined;
        const pending = pendingRecords(writer.doc, draftId);
        const draft = writer.view({ draft: draftId });
        const live = writer.view(LIVE);
        const recordsOf = new Map(
          nodes.map((node) => {
            if ((draft.nodes.get(node) ?? live.nodes.get(node))?.kind !== "folder")
              documents.add(node as DocumentId);
            return [node, recordsOfItem(draft, pending, node)];
          }),
        );
        const chosen = new Set(
          [...recordsOf.values()].flatMap((records) => records.map((r) => r.id)),
        );
        if (!chosen.size) return false;
        const { copies } = applyDraft(
          writer,
          draftId,
          userActor(click.userId),
          click.treeCommand,
          [...chosen],
          saw,
          click.judge.closed,
        );
        const copied = new Set(copies.map((copy) => copy.carries));
        for (const [node, records] of recordsOf)
          if (records.some((record) => copied.has(record.carries ?? record.id))) landed.add(node);
        return true;
      },
    });
    if (applied) {
      await currentDrizzleDb(input.db)
        .insert(applyCommandTrees)
        .values({ commandId: click.commandId, draftId });
      for (const documentId of documents)
        runAfterDrizzleCommit(() => input.onCommitted(documentId));
    }
    return landed;
  }

  return { apply };
}
