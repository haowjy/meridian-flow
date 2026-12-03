import type { CommandId, DraftId, ThreadId, TurnId, UserId } from "@meridian/contracts";
import type { TurnDraftState } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { commands, documents, treeEditReceipts, treeNodes } from "@meridian/database/schema";
import {
  changeUndone,
  draftedFates,
  LIVE,
  newestDrafted,
  SYSTEM_ACTOR,
  settledRecords,
  type TakenBack,
  type TreeWriter,
  takeBackAll,
  type UndoAnswer,
  type UndoReport,
  type UndoStep,
  undoReports,
  userActor,
} from "@meridian/project-tree";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../shared/uuid.js";
import {
  previewTreeOwnerFate,
  readTreeOwnerFate,
  type TreeList,
  type TreeListStore,
} from "../../tree/index.js";
import type { AgentTreeHistory, TreeReceipt, TreeReceiptInput } from "../contracts.js";
import { treeCommand, treeListOfNode, treeListsOfNodes } from "./drizzle-draft-tree-lists.js";

export type TreePlan = {
  steps: TreeReceipt[];
  taken: TreeReceipt[];
  undoneByCard: number;
  lists: TreeList[];
  documents: { documentId: string; restore: boolean }[];
  createdDocuments: string[];
};

export const NO_TREE_STEPS: TreePlan = {
  steps: [],
  taken: [],
  undoneByCard: 0,
  lists: [],
  documents: [],
  createdDocuments: [],
};

export function createTurnTreeInverse(deps: {
  db: Database;
  treeLists: Pick<TreeListStore, "read" | "submit">;
  history: () => Pick<AgentTreeHistory, "turnSteps" | "recordAgentTreeChange">;
}) {
  const db = () => currentDrizzleDb(deps.db);

  async function draftStates(
    threadId: ThreadId,
    turnId: TurnId,
    restored: readonly { draft: DraftId; press: CommandId }[],
  ): Promise<Record<string, TurnDraftState>> {
    const restores = new Set(restored.map(({ draft, press }) => treeCommand(press, draft)));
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
    const reversalIds = [
      ...new Set(
        entriesWithFate.flatMap(({ fate, command }) => {
          if (fate === "pending" || fate === "applied" || !command || restores.has(command))
            return [];
          const [commandId] = command.split("_", 1);
          return isUuid(commandId) ? [commandId as CommandId] : [];
        }),
      ),
    ];
    const reversals = new Set(
      reversalIds.length
        ? (
            await db()
              .select({ id: commands.id })
              .from(commands)
              .where(and(inArray(commands.id, reversalIds), eq(commands.kind, "reverse_turn")))
          ).map(({ id }) => id)
        : [],
    );
    const states: Record<string, TurnDraftState> = {};
    const rank = { discarded: 0, undone: 1, applied: 2, pending: 3 } as const;
    for (const { node, fate, command } of entriesWithFate) {
      const undone =
        command && (restores.has(command) || reversals.has(command.split("_")[0] as CommandId));
      const state =
        fate === "applied" || fate === "pending" ? fate : undone ? "undone" : "discarded";
      const was = states[node];
      if (!was || rank[state] > rank[was as keyof typeof rank]) states[node] = state;
    }
    return states;
  }

  async function createdDocuments(threadId: ThreadId, turnId: TurnId): Promise<string[]> {
    const creates = await db()
      .select({ id: treeEditReceipts.nodeId })
      .from(treeEditReceipts)
      .where(
        and(
          eq(treeEditReceipts.threadId, threadId),
          eq(treeEditReceipts.turnId, turnId),
          eq(treeEditReceipts.kind, "write"),
          eq(treeEditReceipts.op, "create"),
        ),
      );
    return creates.map((row) => row.id as string);
  }

  async function plan(
    threadId: ThreadId,
    turnId: TurnId,
    beforeRead?: (lists: readonly TreeList[]) => void,
  ): Promise<TreePlan> {
    const created = await createdDocuments(threadId, turnId);
    const { open: steps, undoneByCard } = await deps.history().turnSteps(threadId, turnId);
    const open = steps.filter((step) => !step.draftId);
    if (open.length === 0) return { ...NO_TREE_STEPS, undoneByCard, createdDocuments: created };
    const ids = open.map((step) => step.subject);
    const listOf = await treeListsOfNodes(deps.db, [...new Set(ids)]);
    beforeRead?.([...listOf.values()]);
    const subjects = new Set(
      (
        await db().select({ id: documents.id }).from(documents).where(inArray(documents.id, ids))
      ).map((row) => row.id as string),
    );
    const live = new Map(
      (
        await db()
          .select({ id: treeNodes.id, trashRecord: treeNodes.trashRecord })
          .from(treeNodes)
          .where(inArray(treeNodes.id, ids))
      ).map((row) => [row.id as string, row.trashRecord]),
    );
    const byList = new Map<string, { list: TreeList; receipts: TreeReceipt[] }>();
    for (const step of open) {
      const list = listOf.get(step.subject);
      if (!list) continue;
      const key = JSON.stringify(list);
      const entry = byList.get(key) ?? { list, receipts: [] };
      entry.receipts.push(step);
      byList.set(key, entry);
    }
    const answers = new Map<string, UndoAnswer>();
    for (const { list, receipts } of byList.values()) {
      const ownerFate = await (beforeRead ? readTreeOwnerFate : previewTreeOwnerFate)(
        deps.db,
        list,
      );
      if (ownerFate) {
        for (const receipt of receipts)
          for (const entry of receipt.records)
            answers.set(entry.record, ownerFate === "purged" ? "purged" : "closed");
        continue;
      }
      const read = await deps.treeLists.read({
        lists: [list],
        view: ([end]) => (end ? reportsOf(end.writer, receipts) : new Map<string, UndoReport>()),
      });
      for (const [record, report] of read) answers.set(record, report.answer);
    }
    const fates = new Map<TreeReceipt, ReturnType<typeof changeUndone> | "purged">();
    for (const step of open) {
      const own = step.records.map((entry) => answers.get(entry.record));
      fates.set(
        step,
        own.some((answer) => answer === undefined) ? "purged" : changeUndone(own as UndoAnswer[]),
      );
    }
    const acting = open.filter((step) => fates.get(step) === "acts");
    const lists = new Map<string, TreeList>();
    for (const step of acting) {
      const list = listOf.get(step.subject);
      if (list) lists.set(JSON.stringify(list), list);
    }
    const restores = (step: TreeReceipt) => step.op === "delete";
    const undoesSubject = (step: TreeReceipt) =>
      step.records.some(
        (entry) => entry.node === step.subject && answers.get(entry.record) === "undoes",
      );
    return {
      steps: acting,
      taken: open.filter((step) => fates.get(step) === "taken"),
      undoneByCard,
      lists: [...lists.values()],
      documents: acting.flatMap((step) => {
        const restore = restores(step);
        const placed = live.has(step.subject) && live.get(step.subject) === null;
        return subjects.has(step.subject) && (restore ? undoesSubject(step) : placed)
          ? [{ documentId: step.subject, restore }]
          : [];
      }),
      createdDocuments: created,
    };
  }

  async function run(
    plan: Pick<TreePlan, "steps" | "taken" | "undoneByCard">,
    input: {
      threadId: ThreadId;
      userId: UserId | undefined;
    },
  ): Promise<{ reversed: number }> {
    const actor = input.userId ? userActor(input.userId) : SYSTEM_ACTOR;
    let reversed = plan.undoneByCard;
    const record = (receipt: TreeReceipt, fields: Pick<TreeReceiptInput, "nodes" | "records">) =>
      deps.history().recordAgentTreeChange({
        subject: receipt.subject,
        op: receipt.op,
        threadId: input.threadId,
        ...(receipt.turnId ? { turnId: receipt.turnId as TurnId } : {}),
        shownAt: receipt.shownAt ?? "",
        reverses: { kind: "undo", receipt: receipt.id },
        ...fields,
      });

    const nodesOf = (receipt: TreeReceipt) =>
      receipt.nodes.map((nodeId) => ({ nodeId, beforeAt: null, afterAt: null }));
    for (const receipt of plan.taken) {
      reversed++;
      await record(receipt, { nodes: nodesOf(receipt), records: [] });
    }

    let batch: { list: TreeList; receipts: TreeReceipt[] } | null = null;
    const flush = async () => {
      if (!batch) return;
      const { list, receipts } = batch;
      batch = null;
      const { result } = await deps.treeLists.submit({
        lists: [list],
        make: ([{ writer }]) => {
          const walked = takeBackAll(writer, actor, stepsOf(receipts));
          const taken = receipts.map((receipt) => {
            const made: { record: string; node: string }[] = [];
            const answers: UndoAnswer[] = [];
            for (const entry of receipt.records.toReversed()) {
              const back = walked.get(entry.record) as TakenBack;
              if (typeof back === "string") answers.push(back);
              else {
                answers.push("undoes");
                made.push({ record: back.id, node: entry.node });
              }
            }
            const fate = changeUndone(answers.filter((answer) => answer !== "undoes"));
            return {
              receipt,
              made,
              stayed: fate !== "taken",
            };
          });
          return taken;
        },
      });
      for (const { receipt, made, stayed } of result) {
        if (made.length === 0 && stayed) continue;
        reversed++;
        await record(receipt, { nodes: nodesOf(receipt), records: made });
      }
    };

    for (const receipt of plan.steps) {
      const list = await treeListOfNode(deps.db, receipt.subject);
      if (!list) continue;
      if (batch && JSON.stringify(batch.list) === JSON.stringify(list))
        batch.receipts.push(receipt);
      else {
        await flush();
        batch = { list, receipts: [receipt] };
      }
    }
    await flush();
    return { reversed };
  }

  return { plan, run, draftStates, createdDocuments };
}

const stepsOf = (receipts: readonly TreeReceipt[]): UndoStep[] =>
  receipts.flatMap((receipt) =>
    receipt.records.toReversed().map((entry) => ({ id: entry.record, view: LIVE })),
  );

const reportsOf = (writer: TreeWriter, receipts: readonly TreeReceipt[]) =>
  undoReports(writer, stepsOf(receipts));
