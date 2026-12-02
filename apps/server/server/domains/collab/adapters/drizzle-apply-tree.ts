import type { CommandId, DocumentId, DraftId, UserId } from "@meridian/contracts";
import type { Database } from "@meridian/database";
import { applyCommandTrees } from "@meridian/database/schema";
import {
  applyDraft,
  LIVE,
  pendingRecords,
  recordsOfItem,
  type TreeRecord,
  userActor,
} from "@meridian/project-tree";
import { currentDrizzleDb, runAfterDrizzleCommit } from "../../../shared/drizzle-transaction.js";
import type { ListWriter, TreeJudge, TreeList, TreeListStore } from "../../tree/index.js";
import type { TreeCut } from "../domain/press.js";

type TreeApplyItem = {
  node: string;
  list: TreeList | null;
  tree: boolean;
};

function sameTreeList(a: TreeList, b: TreeList): boolean {
  return a.kind === "project"
    ? b.kind === "project" && a.projectId === b.projectId
    : b.kind === "account" && a.userId === b.userId;
}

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
    saw: TreeCut | undefined;
    items: readonly TreeApplyItem[];
    judge: TreeJudge;
  }) {
    const { draftId, items } = click;
    const lists: TreeList[] = [];
    for (const { list } of items)
      if (list && !lists.some((other) => sameTreeList(list, other))) lists.push(list);
    const landed = new Set<string>();
    const trashed = new Set<string>();
    if (lists.length === 0) return { landed, trashed };
    const documents = new Set<DocumentId>();
    const actor = userActor(click.userId);

    const { result: perList } = await input.treeLists.submit({
      lists,
      make: (writers) => {
        const rows: { scope: "project" | "account" }[] = [];
        for (const [at, end] of writers.entries()) {
          const { writer } = end;
          const list = lists[at] as TreeList;
          const saw = cutOf(click.saw, list.kind, end);
          const pending = pendingRecords(writer.doc, draftId);
          const draft = writer.view({ draft: draftId });
          const liveBefore = writer.view(LIVE);
          const mine = items.filter((it) => it.list !== null && sameTreeList(it.list, list));
          const recordsOf = new Map<string, TreeRecord[]>();
          for (const it of mine) {
            if ((draft.nodes.get(it.node) ?? liveBefore.nodes.get(it.node))?.kind !== "folder")
              documents.add(it.node as DocumentId);
            const ran =
              it.tree ||
              pending.some((record) => record.type === "create" && record.node === it.node);
            recordsOf.set(it.node, ran ? recordsOfItem(draft, pending, it.node) : []);
          }
          const chosen = [...recordsOf.values()].flat();
          const applied = chosen.length
            ? applyDraft(
                writer,
                draftId,
                actor,
                click.treeCommand,
                [...new Set(chosen.map((record) => record.id))],
                saw,
                click.judge.closed,
              )
            : null;
          const copied = new Set((applied?.copies ?? []).map((copy) => copy.carries));
          for (const it of mine)
            if (
              (recordsOf.get(it.node) ?? []).some((record) =>
                copied.has(record.carries ?? record.id),
              )
            )
              landed.add(it.node);
          if (!applied) continue;
          rows.push({ scope: list.kind });
          const deletes = applied.copies.filter((record) => record.type === "delete");
          if (!deletes.length) continue;
          const liveAfter = writer.view(LIVE);
          for (const record of deletes)
            for (const id of [record.node, ...record.cascade])
              if (!liveBefore.nodes.get(id)?.trashed && liveAfter.nodes.get(id)?.trashed)
                trashed.add(id);
        }
        return rows;
      },
    });

    const tx = currentDrizzleDb(input.db);
    if (perList.length > 0)
      await tx.insert(applyCommandTrees).values(
        perList.map((row) => ({
          commandId: click.commandId,
          draftId,
          scope: row.scope,
        })),
      );
    if (perList.length > 0) {
      for (const documentId of documents)
        runAfterDrizzleCommit(() => input.onCommitted(documentId));
    }
    return { landed, trashed };
  }

  return { apply };
}

function cutOf(cut: TreeCut | undefined, scope: TreeList["kind"], end: ListWriter) {
  const one = cut?.[scope];
  return one && one.list === end.list ? one.vector : undefined;
}
