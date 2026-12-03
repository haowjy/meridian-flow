import { undoInRooms } from "@meridian/agent-edit/integration";
import type {
  CommandId,
  DocumentId,
  DraftId,
  ProjectId,
  ThreadId,
  TurnId,
  UserId,
} from "@meridian/contracts";
import { parseDraftItemKey } from "@meridian/contracts";
import type {
  PressAction,
  PressResult,
  PressUndoResult,
  SkippedPressList,
} from "@meridian/contracts/drafts";
import { type DocumentRoom, loroRoomName } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import {
  applyCommandTrees,
  commands,
  documentForks,
  pressChanges,
  treeNodeIds,
} from "@meridian/database/schema";
import {
  applyBlocks,
  type ChangeSelection,
  type DocChange,
  discardBlocks,
  editSince,
  encodeChanges,
  type PressedChange,
  type RoomDocs,
  type RoomVersion,
  undoPress,
} from "@meridian/document-model";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import {
  discardedBy,
  listRecords,
  restoreDiscard,
  undoApply,
  userActor,
} from "@meridian/project-tree";
import { and, eq } from "drizzle-orm";
import type { LoroDoc } from "loro-crdt";
import type { CommandEnvelope } from "../../../shared/commands/command-record.js";
import {
  currentDrizzleDb,
  type DrizzleDb,
  requireWriteKeys,
} from "../../../shared/drizzle-transaction.js";
import type { WorkProjectionMutation } from "../../projects/index.js";
import type { TreeListStore } from "../../tree/index.js";
import { markFork } from "../rooms/postgres-document-rooms.js";
import { createApplyTreeOperations } from "./drizzle-apply-tree.js";
import { runDocumentCommand } from "./drizzle-document-commands.js";
import { type ReceiptWrite, recordDocumentEdit } from "./drizzle-document-edits.js";
import { type DraftTreeList, treeCommand } from "./drizzle-draft-tree-lists.js";
import { type PressPlan, planPress } from "./drizzle-press-plan.js";
import {
  draftsTouchedByTurn,
  type RestorePart,
  type RestorePlan,
  readRooms,
  restoredParts,
  restorePlan,
  turnHasHomeEdits,
} from "./drizzle-turn-restore.js";
import { discardTreeRecords } from "./drizzle-work-tree-discard.js";
import type { UsageEvents } from "./usage-events.js";

export type PressCommand = {
  envelope: CommandEnvelope;
  request: PressAction;
};

export type PressUndoCommand = { envelope: CommandEnvelope; pressCommandId: string };

export type PressStore = {
  press(command: PressCommand): Promise<PressResult>;
  undo(command: PressUndoCommand): Promise<PressUndoResult>;
};

const ORIGIN = "server:press";

export function createDrizzlePress(
  db: Database,
  deps: {
    workProjection: Pick<WorkProjectionMutation, "mutate"> &
      Partial<Pick<WorkProjectionMutation, "liveChangedUnder">>;
    rooms: DocumentRooms<DrizzleDb>;
    treeLists: Pick<TreeListStore, "read" | "submit">;
    onCommitted(documentId: DocumentId): Promise<void>;
    usage?: Pick<UsageEvents, "pressUndone">;
  },
) {
  const tx = () => currentDrizzleDb(db);
  const treeHalf = createApplyTreeOperations({
    db,
    treeLists: deps.treeLists,
    onCommitted: deps.onCommitted,
  });

  async function textDocuments(
    draft: DraftId,
    listId: string,
    document: DocumentId | undefined,
  ): Promise<DocumentId[]> {
    const rows = await tx()
      .select({ documentId: documentForks.documentId })
      .from(documentForks)
      .innerJoin(treeNodeIds, eq(treeNodeIds.id, documentForks.documentId))
      .where(
        and(
          eq(documentForks.draftId, draft),
          eq(treeNodeIds.listId, listId),
          document ? eq(documentForks.documentId, document) : eq(documentForks.pending, true),
        ),
      );
    return rows.map((row) => row.documentId as DocumentId).sort();
  }

  async function commitCopy(
    room: Extract<DocumentRoom, { kind: "fork" }>,
    changes: { live: DocChange[]; fork: DocChange[] },
  ): Promise<boolean> {
    if (changes.live.length)
      await deps.rooms.commit(
        tx(),
        { kind: "live", documentId: room.documentId },
        encodeChanges(changes.live),
        ORIGIN,
      );
    if (changes.fork.length)
      await deps.rooms.commit(tx(), room, encodeChanges(changes.fork), ORIGIN);
    return changes.live.length + changes.fork.length > 0;
  }

  async function pressText(
    envelope: CommandEnvelope,
    verdict: "apply" | "discard",
    draft: DraftId,
    documentId: DocumentId,
    selection: ChangeSelection,
  ): Promise<boolean> {
    const room = { kind: "fork" as const, draftId: draft, documentId };
    const copy = await deps.rooms.read(room);
    try {
      const by = { press: envelope.commandId };
      const pressed =
        verdict === "apply"
          ? applyBlocks(copy, selection, { by })
          : discardBlocks(copy, selection, { by });
      const committed = await commitCopy(room, pressed);
      await markFork(tx(), room, copy);
      if (pressed.pressed.length)
        await tx()
          .insert(pressChanges)
          .values({
            commandId: envelope.commandId as CommandId,
            draftId: draft,
            documentId,
            changes: pressed.pressed,
          });
      return committed;
    } finally {
      copy.free();
    }
  }

  async function takeBack(
    envelope: CommandEnvelope,
    parts: readonly RestorePart[],
    turn: TurnId | null,
  ): Promise<DocumentId[]> {
    const copies = await readRooms(deps.rooms, parts);
    try {
      const rooms = new Map<string, { forward: DocChange[]; since: RoomVersion }>();
      for (const { room } of parts) {
        const name = loroRoomName(room);
        if (rooms.has(name)) continue;
        const copy = copies.get(name) as RoomDocs;
        rooms.set(name, {
          forward: copy.live ? copy.forward().restore : [],
          since: copy.shownVersion(),
        });
      }
      const undone = undoInRooms(parts, (room) => copies.get(loroRoomName(room)) as RoomDocs, {
        press: envelope.commandId,
      });
      const taken = new Map(undone.rooms.map(({ room, changes }) => [loroRoomName(room), changes]));
      const receipts = new Map<DocumentId, ReceiptWrite["receipts"]>();
      for (const [name, { forward, since }] of rooms) {
        const copy = copies.get(name) as RoomDocs;
        const here = parts.filter((part) => loroRoomName(part.room) === name);
        const { room, documentId, origin } = here[0] as RestorePart;
        const changes = taken.get(name) ?? [];
        const written = [...forward, ...changes];
        if (room.kind === "fork") {
          await commitCopy(room, { live: [], fork: written });
          await markFork(tx(), room, copy);
        } else if (written.length)
          await deps.rooms.commit(tx(), room, encodeChanges(written), ORIGIN);
        if (!changes.length) continue;
        const went = here.filter((part) => !undone.compacted.has(part));
        receipts.set(documentId, [
          ...(receipts.get(documentId) ?? []),
          {
            origin,
            targets: went.map(({ editId, ordinal }) => ({ editId, ordinal })),
            write: { edit: editSince(copy, since, new Set(changes.map((change) => change.key))) },
          },
        ]);
      }
      for (const [documentId, parts] of receipts)
        await recordDocumentEdit(tx(), {
          documentId,
          actor: "human",
          actorUserId: envelope.accountId as UserId,
          turnId: turn,
          kind: "undo",
          actionId: envelope.commandId,
          commandId: envelope.commandId,
          receipts: parts,
        });
      return [...receipts.keys()].sort();
    } finally {
      for (const copy of copies.values()) copy.free();
    }
  }

  async function restoreDraft(
    envelope: CommandEnvelope,
    list: DraftTreeList,
    draftId: DraftId,
    restore: RestorePlan,
  ) {
    const documents = await takeBack(envelope, restore.parts, null);
    const discarded = restore.records.length
      ? await discardTreeRecords(deps, {
          list,
          draftId,
          records: restore.records,
          userId: envelope.accountId,
          commandId: treeCommand(envelope.commandId, draftId),
          trash: true,
        })
      : { had: new Set<DocumentId>(), trashed: [] };
    return { documents, ...discarded };
  }

  async function restoreTurn(envelope: CommandEnvelope, turn: TurnId, plan: PressPlan) {
    const documents: { documentId: DocumentId; draftId: DraftId }[] = [];
    const tree = new Set<DocumentId>();
    const trashed = new Set<string>();
    return mutateLists(plan, envelope, async () => {
      for (const { list, drafts } of plan.targets)
        for (const draftId of drafts) {
          const restore = await restorePlan(tx(), deps.treeLists, turn, draftId, list);
          const result = await restoreDraft(envelope, list, draftId, restore);
          for (const documentId of result.documents) documents.push({ documentId, draftId });
          for (const node of result.had) tree.add(node);
          for (const node of result.trashed) trashed.add(node);
        }
      return { documents, tree, trashed };
    });
  }

  async function reverseTurnDrafts(
    envelope: CommandEnvelope,
    turn: { threadId: ThreadId; turnId: TurnId },
  ) {
    if (!(await turnHasHomeEdits(tx(), turn, envelope.accountId)))
      return { documents: [], tree: 0 };
    const plan = await planPress(db, deps.rooms, envelope, {
      kind: "restore",
      turn: turn.turnId,
      drafts: await draftsTouchedByTurn(tx(), turn.turnId),
    });
    const restored = await restoreTurn(envelope, turn.turnId, plan);
    return { documents: restored.documents, tree: restored.tree.size };
  }

  async function storedPress(
    envelope: CommandEnvelope,
    id: string,
  ): Promise<{ result: PressResult; pressedAt: Date } | null> {
    const [row] = await tx()
      .select({ outcome: commands.outcome, pressedAt: commands.createdAt })
      .from(commands)
      .where(
        and(
          eq(commands.id, id as CommandId),
          eq(commands.accountId, envelope.accountId),
          eq(commands.projectId, envelope.projectId as ProjectId),
          eq(commands.kind, "press"),
        ),
      );
    return row?.outcome.status === "done" && row.outcome.result
      ? { result: row.outcome.result as PressResult, pressedAt: row.pressedAt }
      : null;
  }

  async function mutateLists<T>(plan: PressPlan, envelope: CommandEnvelope, run: () => Promise<T>) {
    requireWriteKeys(plan.writeKeys);
    const lists = plan.targets.map(({ list }) => list);
    const result = lists.some(({ projectId }) => projectId === envelope.projectId)
      ? await deps.workProjection.mutate(
          { projects: [envelope.projectId], drafts: plan.drafts },
          run,
        )
      : await run();
    if (lists.some(({ projectId }) => projectId !== envelope.projectId))
      deps.workProjection.liveChangedUnder?.(plan.drafts);
    return result;
  }

  async function press(command: PressCommand): Promise<PressResult> {
    const { envelope, request } = command;
    const answer = (
      documents: Set<string>,
      tree: Set<string>,
      trashed: string[],
      skippedLists: SkippedPressList[],
    ): PressResult => ({
      status: "pressed",
      commandId: envelope.commandId as CommandId,
      ...request,
      documents: [...documents].sort() as DocumentId[],
      items: [...tree].sort().map((node) => ({ node, tree: true as const })),
      ...(trashed.length > 0 ? { trashed } : {}),
      ...(skippedLists.length > 0 ? { skippedLists } : {}),
    });

    if (request.verdict === "restore") {
      const { turn, draft } = request.scope;
      const plan = await planPress(db, deps.rooms, envelope, {
        kind: "restore",
        turn,
        drafts: [draft],
      });
      return runDocumentCommand(
        db,
        envelope,
        async () => {
          const restored = await restoreTurn(envelope, turn, plan);
          return answer(
            new Set(restored.documents.map(({ documentId }) => documentId)),
            restored.tree,
            [...restored.trashed],
            plan.skippedLists,
          );
        },
        undefined,
        plan.writeKeys,
      );
    }

    const plan = await planPress(db, deps.rooms, envelope, { kind: "review", action: request });
    const { scope, verdict } = request;
    const item =
      scope.kind === "change" || scope.kind === "document" ? parseDraftItemKey(scope.item) : null;
    const selection: ChangeSelection = scope.kind === "change" ? [scope.change] : "all";
    return runDocumentCommand(
      db,
      envelope,
      () =>
        mutateLists(plan, envelope, async () => {
          const documents = new Set<string>();
          const tree = new Set<string>();
          const trashed = new Set<string>();
          for (const draftId of plan.drafts) {
            for (const { list, id } of plan.targets) {
              for (const documentId of await textDocuments(draftId, id, item?.documentId))
                if (await pressText(envelope, verdict, draftId, documentId, selection))
                  documents.add(documentId);
              if (scope.kind === "change") continue;
              const treeInput = {
                list,
                draftId,
                userId: envelope.accountId,
                commandId: treeCommand(envelope.commandId, draftId),
              };
              if (verdict === "apply") {
                const applied = await treeHalf.apply({
                  ...treeInput,
                  commandId: envelope.commandId as CommandId,
                  treeCommand: treeInput.commandId,
                  document: item?.documentId,
                });
                for (const node of applied.landed) tree.add(node);
                for (const node of applied.trashed) trashed.add(node);
              } else {
                const discarded = await discardTreeRecords(deps, {
                  ...treeInput,
                  trash: true,
                  ...(item ? { documents: [item.documentId] } : {}),
                });
                for (const node of discarded.had) tree.add(node);
                for (const node of discarded.trashed) trashed.add(node);
              }
            }
          }
          return answer(documents, tree, [...trashed], plan.skippedLists);
        }),
      undefined,
      plan.writeKeys,
    );
  }

  function trashedBy(doc: LoroDoc, discarded: string, trashed: readonly string[]): string[] {
    if (!trashed.length) return [];
    const made = new Set(
      discardedBy(doc, discarded).records.flatMap((record) =>
        record.type === "create" ? [record.node] : [],
      ),
    );
    if (!made.size) return [];
    const records = new Map(listRecords(doc).map((record) => [record.id, record]));
    return trashed.filter((id) => {
      const record = records.get(id);
      return record?.type === "delete" && made.has(record.node);
    });
  }

  async function undoDiscardTree(
    envelope: CommandEnvelope,
    list: DraftTreeList,
    pressId: CommandId,
    draft: DraftId,
    trashed: readonly string[],
    tree: Set<string>,
  ) {
    await deps.treeLists.submit({
      lists: [list],
      make: ([{ writer }]) => {
        const pressedHere = treeCommand(pressId, draft);
        const restored = restoreDiscard(
          writer,
          pressedHere,
          userActor(envelope.accountId),
          draft,
          treeCommand(envelope.commandId, draft),
          trashedBy(writer.doc, pressedHere, trashed),
        );
        if (restored !== "already")
          for (const record of [...restored.copies, ...restored.back]) tree.add(record.node);
      },
    });
  }

  async function undo({ envelope, pressCommandId }: PressUndoCommand): Promise<PressUndoResult> {
    const pressId = pressCommandId as CommandId;
    const original = await storedPress(envelope, pressId);
    const plan =
      original &&
      (await planPress(db, deps.rooms, envelope, { kind: "undo", pressed: original.result }));
    return runDocumentCommand(
      db,
      envelope,
      async () => {
        const documents = new Set<DocumentId>();
        const tree = new Set<string>();
        const answer = (skippedLists: SkippedPressList[] = []): PressUndoResult => ({
          status: "unpressed",
          commandId: envelope.commandId as CommandId,
          pressCommandId: pressId,
          documents: [...documents].sort(),
          tree: [...tree].sort(),
          ...(skippedLists.length > 0 ? { skippedLists } : {}),
        });
        if (!original || !plan) return answer();
        const pressed = original.result;
        return mutateLists(plan, envelope, async () => {
          if (pressed.verdict === "restore") {
            const { draft, turn } = pressed.scope;
            if (plan.drafts.includes(draft)) {
              const parts = (await restoredParts(tx(), pressId)).filter(({ documentId }) =>
                plan.documents.has(documentId),
              );
              for (const id of await takeBack(envelope, parts, turn)) documents.add(id);
              for (const { list } of plan.trees)
                await undoDiscardTree(envelope, list, pressId, draft, pressed.trashed ?? [], tree);
            }
          } else {
            const by = userActor(envelope.accountId);
            const author = { press: envelope.commandId };
            const [trees, texts] = await Promise.all([
              tx()
                .select({ draftId: applyCommandTrees.draftId })
                .from(applyCommandTrees)
                .where(eq(applyCommandTrees.commandId, pressId)),
              tx().select().from(pressChanges).where(eq(pressChanges.commandId, pressId)),
            ]);
            const appliedDrafts = new Set(trees.map(({ draftId }) => draftId));
            for (const draft of [...plan.drafts].reverse()) {
              for (const row of texts) {
                if (row.draftId !== draft || !plan.documents.has(row.documentId)) continue;
                const documentId = row.documentId as DocumentId;
                const room = { kind: "fork" as const, draftId: draft, documentId };
                const copy = await deps.rooms.read(room);
                try {
                  const changes = row.changes as PressedChange[];
                  if (await commitCopy(room, undoPress(copy, changes, { by: author })))
                    documents.add(documentId);
                  await markFork(tx(), room, copy);
                } finally {
                  copy.free();
                }
              }
              for (const { list } of plan.trees) {
                if (pressed.verdict === "discard") {
                  await undoDiscardTree(
                    envelope,
                    list,
                    pressId,
                    draft,
                    pressed.trashed ?? [],
                    tree,
                  );
                } else if (appliedDrafts.has(draft)) {
                  await deps.treeLists.submit({
                    lists: [list],
                    make: ([{ writer }]) => {
                      const result = undoApply(
                        writer,
                        treeCommand(pressId, draft),
                        by,
                        treeCommand(envelope.commandId, draft),
                      );
                      for (const record of result.undone) tree.add(record.node);
                    },
                  });
                }
              }
            }
          }
          deps.usage?.pressUndone({
            projectId: envelope.projectId,
            verdict: pressed.verdict,
            pressedAt: original.pressedAt,
            documentIds: [...documents],
          });
          return answer(plan.skippedLists);
        });
      },
      undefined,
      plan?.writeKeys,
    );
  }

  return { press, undo, reverseTurnDrafts };
}
