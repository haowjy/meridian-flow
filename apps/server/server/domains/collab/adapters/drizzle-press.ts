import { undoInRooms } from "@meridian/agent-edit/integration";
import type {
  CommandId,
  DocumentId,
  DraftId,
  ProjectId,
  ThreadId,
  TurnId,
  UserId,
  WorkId,
} from "@meridian/contracts";
import { parseDraftItemKey } from "@meridian/contracts";
import type { PressAction, PressResult, PressUndoResult } from "@meridian/contracts/drafts";
import { type DocumentRoom, loroRoomName, parseLoroRoomName } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import {
  applyCommandTrees,
  commands,
  documentForks,
  drafts,
  pressChanges,
  treeLists,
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
  pendingRecords,
  restoreDiscard,
  undoApply,
  userActor,
} from "@meridian/project-tree";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { LoroDoc } from "loro-crdt";
import type { CommandEnvelope } from "../../../shared/commands/command-record.js";
import {
  assertOutsideTransaction,
  currentDrizzleDb,
  type DrizzleDb,
  requireWriteKeys,
} from "../../../shared/drizzle-transaction.js";
import type { WorkProjectionMutation } from "../../projects/index.js";
import { listIdOf, type TreeListStore, treeListById, writeKeysForLists } from "../../tree/index.js";
import type { Drafts } from "../domain/drafts.js";
import type { TreeCut } from "../domain/press.js";
import { markFork } from "../rooms/postgres-document-rooms.js";
import { createApplyTreeOperations } from "./drizzle-apply-tree.js";
import { runDocumentCommand } from "./drizzle-document-commands.js";
import { type ReceiptWrite, recordDocumentEdit } from "./drizzle-document-edits.js";
import { scopeAccess } from "./drizzle-draft-list-scopes.js";
import {
  type DraftTreeList,
  listsHoldingDrafts,
  treeCommand,
  treeListsOfNodes,
} from "./drizzle-draft-tree-lists.js";
import {
  draftsTouchedByTurn,
  listsTouchedByTurn,
  type RestorePart,
  type RestorePlan,
  readRooms,
  restoredParts,
  restorePlan,
  turnHasHomeEdits,
} from "./drizzle-turn-restore.js";
import { discardTreeRecords, hasDiscardableRecords } from "./drizzle-work-tree-discard.js";
import type { UsageEvents } from "./usage-events.js";

export type PressCommand = {
  envelope: CommandEnvelope;
  request: PressAction & {
    saw?: TreeCut | null;
    liveVersions?: ReadonlyMap<DocumentId, RoomVersion>;
  };
};

export class DraftListPressDenied extends Error {}

export type PressUndoCommand = { envelope: CommandEnvelope; pressCommandId: string };

export type PressStore = {
  press(command: PressCommand): Promise<PressResult>;
  undo(command: PressUndoCommand): Promise<PressUndoResult>;
};

type ReviewAction = Exclude<PressAction, { verdict: "restore" }>;
type PressList = { list: DraftTreeList; id: string | null };

type DraftPart = {
  draft: DraftId;
  documents: DocumentId[] | "all";
  change: string | null;
  tree: DocumentId[] | "all";
};

const ORIGIN = "server:press";

export function createDrizzlePress(
  db: Database,
  deps: {
    workProjection: Pick<WorkProjectionMutation, "mutate"> &
      Partial<Pick<WorkProjectionMutation, "liveChangedUnder">>;
    drafts: Pick<Drafts, "readForWrite">;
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

  async function partsOf(scope: PressAction["scope"]): Promise<DraftPart[]> {
    if (scope.kind === "turn") return [];
    if (scope.kind === "change" || scope.kind === "document") {
      const item = parseDraftItemKey(scope.item);
      if (!item) return [];
      return [
        {
          draft: item.draftId,
          documents: [item.documentId],
          change: scope.kind === "change" ? scope.change : null,
          tree: scope.kind === "change" ? [] : [item.documentId],
        },
      ];
    }
    const ids =
      scope.kind === "draft"
        ? [scope.draft]
        : (
            await tx()
              .select({ id: drafts.id })
              .from(drafts)
              .where(
                and(
                  eq(drafts.workId, scope.work as WorkId),
                  inArray(drafts.id, scope.drafts),
                  isNull(drafts.deletedAt),
                ),
              )
              .orderBy(asc(drafts.id))
          ).map((row) => row.id as DraftId);
    return ids.map((draft) => ({ draft, documents: "all", change: null, tree: "all" }));
  }

  async function textDocuments(part: DraftPart, listId: string | null): Promise<DocumentId[]> {
    if (!listId) return [];
    const rows = await tx()
      .select({ documentId: documentForks.documentId })
      .from(documentForks)
      .innerJoin(treeNodeIds, eq(treeNodeIds.id, documentForks.documentId))
      .where(
        and(
          eq(documentForks.draftId, part.draft),
          eq(treeNodeIds.listId, listId),
          part.documents === "all"
            ? eq(documentForks.pending, true)
            : inArray(documentForks.documentId, part.documents),
        ),
      );
    return rows.map((row) => row.documentId as DocumentId).sort();
  }

  async function treeNodes(list: DraftTreeList, part: DraftPart): Promise<string[]> {
    if (part.tree !== "all") return part.tree;
    return deps.treeLists.read({
      lists: [list],
      view: ([{ writer }]) => [
        ...new Set(pendingRecords(writer.doc, part.draft).map(({ node }) => node)),
      ],
    });
  }

  /**
   * A loaded fork saves on a debounce, and its row (that it exists, that it is pending) is what
   * `textDocuments` reads: a tab's first words in a draft, acknowledged just before the press, are
   * in the room but not yet in a row. The press's transaction holds the locks a save takes.
   */
  async function saveLoadedForks(
    drafts: readonly string[],
    listIds: readonly string[],
  ): Promise<void> {
    assertOutsideTransaction("Saving a press's loaded forks");
    if (listIds.length === 0 || drafts.length === 0) return;
    const forks = [...deps.rooms.loaded()].flatMap((name) => {
      const room = parseLoroRoomName(name);
      return room?.kind === "fork" && drafts.includes(room.draftId) ? [room] : [];
    });
    if (!forks.length) return;
    const nodes = await tx()
      .select({ id: treeNodeIds.id })
      .from(treeNodeIds)
      .where(
        and(
          inArray(treeNodeIds.listId, listIds),
          inArray(
            treeNodeIds.id,
            forks.map((room) => room.documentId),
          ),
        ),
      );
    const included = new Set(nodes.map(({ id }) => id));
    for (const room of forks) if (included.has(room.documentId)) await deps.rooms.flush(room);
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
    request: PressCommand["request"],
    draft: DraftId,
    documentId: DocumentId,
    selection: ChangeSelection,
  ): Promise<boolean> {
    const room = { kind: "fork" as const, draftId: draft, documentId };
    const copy = await deps.rooms.read(room);
    try {
      const by = { press: envelope.commandId };
      const pressed =
        request.verdict === "apply"
          ? applyBlocks(copy, selection, {
              by,
              liveVersion: request.liveVersions?.get(documentId) ?? new Map(),
            })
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

  async function restoreTurn(envelope: CommandEnvelope, turn: TurnId, drafts: readonly DraftId[]) {
    const documents: { documentId: DocumentId; draftId: DraftId }[] = [];
    const tree = new Set<DocumentId>();
    const trashed = new Set<string>();
    if (!drafts.length) return { documents, tree, trashed };
    return deps.workProjection.mutate({ projects: [envelope.projectId], drafts }, async () => {
      const access = await scopeAccess(db, envelope.projectId, envelope.accountId);
      const targets: { draftId: DraftId; list: DraftTreeList }[] = [];
      for (const draftId of drafts) {
        const draft = await deps.drafts.readForWrite(draftId);
        if (draft?.projectId !== envelope.projectId || draft.deletedAt) continue;
        const lists = await listsTouchedByTurn(tx(), turn, draftId);
        for (const list of lists)
          if (canPress(access, list.projectId, "restore")) targets.push({ draftId, list });
      }
      requireWriteKeys(writeKeysForLists(targets.map(({ list }) => list)));
      for (const { draftId, list } of targets) {
        const plan = await restorePlan(tx(), deps.treeLists, turn, draftId, list);
        const result = await restoreDraft(envelope, list, draftId, plan);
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
    const restored = await restoreTurn(
      envelope,
      turn.turnId,
      await draftsTouchedByTurn(tx(), turn.turnId),
    );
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

  function usesAllLists({ listId, scope }: ReviewAction) {
    return !listId && (scope.kind === "draft" || scope.kind === "work");
  }

  function canPress(
    access: Awaited<ReturnType<typeof scopeAccess>>,
    projectId: ProjectId,
    verdict: ReviewAction["verdict"] | "restore",
  ) {
    const target = access.get(projectId);
    return verdict === "apply" ? target?.canApply : target?.canDiscard;
  }

  async function targetLists(
    envelope: CommandEnvelope,
    action: ReviewAction,
    holding?: readonly DraftTreeList[],
  ): Promise<PressList[]> {
    const { projectId, accountId } = envelope;
    if (usesAllLists(action)) {
      const access = await scopeAccess(db, projectId, accountId);
      const candidates = holding?.map((list) => list.projectId) ?? [...access.keys()];
      const allowed = candidates.filter((id) => canPress(access, id, action.verdict));
      if (!allowed.length) return [];
      const rows = await tx()
        .select({ id: treeLists.id, projectId: treeLists.projectId })
        .from(treeLists)
        .where(inArray(treeLists.projectId, allowed))
        .orderBy(asc(treeLists.projectId));
      return rows.map(({ id, projectId }) => ({
        id,
        list: { kind: "project", projectId: projectId as ProjectId },
      }));
    }
    const id = action.listId;
    if (!id) {
      const list = { kind: "project" as const, projectId };
      return [{ list, id: await listIdOf(tx(), list) }];
    }
    const [list, access] = await Promise.all([
      treeListById(tx(), id),
      scopeAccess(db, projectId, accountId),
    ]);
    if (list?.kind !== "project" || !canPress(access, list.projectId, action.verdict))
      throw new DraftListPressDenied("Draft list not available for this action");
    return [{ id, list }];
  }

  async function mutateLists<T>(
    lists: readonly DraftTreeList[],
    envelope: CommandEnvelope,
    ids: readonly DraftId[],
    run: () => Promise<T>,
  ) {
    requireWriteKeys(writeKeysForLists(lists));
    const result = lists.some(({ projectId }) => projectId === envelope.projectId)
      ? await deps.workProjection.mutate({ projects: [envelope.projectId], drafts: ids }, run)
      : await run();
    if (lists.some(({ projectId }) => projectId !== envelope.projectId))
      deps.workProjection.liveChangedUnder?.(ids);
    return result;
  }

  async function livingDrafts(ids: readonly DraftId[], envelope: CommandEnvelope) {
    if (!ids.length) return new Set<DraftId>();
    const living = await tx()
      .select({ id: drafts.id })
      .from(drafts)
      .where(
        and(
          inArray(drafts.id, ids),
          eq(drafts.projectId, envelope.projectId),
          isNull(drafts.deletedAt),
        ),
      );
    return new Set(living.map(({ id }) => id as DraftId));
  }

  async function press(command: PressCommand): Promise<PressResult> {
    const { envelope, request } = command;
    const { saw: _saw, liveVersions: _shown, ...action } = request;
    const answer = (documents: Set<string>, tree: Set<string>, trashed: string[]): PressResult => ({
      status: "pressed",
      commandId: envelope.commandId as CommandId,
      ...action,
      documents: [...documents].sort() as DocumentId[],
      items: [...tree].sort().map((node) => ({ node, tree: true as const })),
      ...(trashed.length > 0 ? { trashed } : {}),
    });

    if (request.verdict === "restore") {
      const { turn, draft } = request.scope;
      return runDocumentCommand(db, envelope, async () => {
        const restored = await restoreTurn(envelope, turn, [draft]);
        return answer(
          new Set(restored.documents.map(({ documentId }) => documentId)),
          restored.tree,
          [...restored.trashed],
        );
      });
    }
    const { listId, scope } = request;
    if (listId && request.saw && request.saw.list !== listId)
      throw new DraftListPressDenied("Draft list does not match the reviewed list");
    const [parts, targets] = await Promise.all([partsOf(scope), targetLists(envelope, request)]);
    await saveLoadedForks(
      parts.map((part) => part.draft),
      targets.flatMap(({ id }) => (id ? [id] : [])),
    );

    return runDocumentCommand(db, envelope, async () => {
      const parts = await partsOf(scope);
      const living = await livingDrafts(
        parts.map(({ draft }) => draft),
        envelope,
      );
      const holding = usesAllLists(request)
        ? await listsHoldingDrafts(tx(), [...living])
        : undefined;
      const targets = await targetLists(envelope, request, holding);
      return mutateLists(
        targets.map(({ list }) => list),
        envelope,
        [...living],
        async () => {
          const plan = [];
          for (const part of parts) {
            if (!living.has(part.draft)) continue;
            for (const { list, id } of targets) {
              const discard = part.tree === "all" ? {} : { documents: part.tree };
              const [nodes, hasDiscard, texts] = await Promise.all([
                request.verdict === "apply" ? treeNodes(list, part) : [],
                request.verdict === "discard" &&
                  (part.tree === "all" || part.tree.length > 0) &&
                  deps.treeLists.read({
                    lists: [list],
                    view: ([{ writer }]) => hasDiscardableRecords(writer.doc, part.draft, discard),
                  }),
                textDocuments(part, id),
              ]);
              plan.push({ part, list, discard, hasDiscard, nodes, texts });
            }
          }
          const documents = new Set<string>();
          const tree = new Set<string>();
          const trashed = new Set<string>();
          for (const { part, list, nodes, texts, discard, hasDiscard } of plan) {
            const selection: ChangeSelection = part.change ? [part.change] : "all";
            for (const documentId of texts)
              if (await pressText(envelope, request, part.draft, documentId, selection))
                documents.add(documentId);
            if (nodes.length === 0 && !hasDiscard) continue;
            if (request.verdict === "apply") {
              const applied = await treeHalf.apply({
                draftId: part.draft,
                userId: envelope.accountId as UserId,
                commandId: envelope.commandId as CommandId,
                treeCommand: treeCommand(envelope.commandId, part.draft),
                saw: request.saw,
                list,
                nodes,
              });
              for (const node of applied.landed) tree.add(node);
              for (const node of applied.trashed) trashed.add(node);
            } else {
              const discarded = await discardTreeRecords(deps, {
                list,
                draftId: part.draft,
                userId: envelope.accountId,
                commandId: treeCommand(envelope.commandId, part.draft),
                trash: true,
                ...discard,
              });
              for (const node of discarded.had) tree.add(node);
              for (const node of discarded.trashed) trashed.add(node);
            }
          }
          return answer(documents, tree, [...trashed]);
        },
      );
    });
  }

  function trashedBy(doc: LoroDoc, discarded: string, trashed: readonly string[]): string[] {
    const made = new Set(
      discardedBy(doc, discarded).records.flatMap((record) =>
        record.type === "create" ? [record.node] : [],
      ),
    );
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

  async function undoRestore(
    envelope: CommandEnvelope,
    pressed: PressResult & Extract<PressAction, { verdict: "restore" }>,
  ) {
    const { draft, turn } = pressed.scope;
    return deps.workProjection.mutate(
      { projects: [envelope.projectId], drafts: [draft] },
      async () => {
        const documents = new Set<string>();
        const tree = new Set<string>();
        const owner = await deps.drafts.readForWrite(draft);
        if (owner?.projectId !== envelope.projectId || owner.deletedAt) return { documents, tree };
        const treeNodes = new Set(pressed.items.map(({ node }) => node));
        const byNode = await treeListsOfNodes(tx(), [...pressed.documents, ...treeNodes]);
        const scopes = new Map<string, { list: DraftTreeList; hasTree: boolean }>();
        for (const [node, list] of byNode) {
          if (list.kind !== "project") continue;
          const scope = scopes.get(list.projectId);
          if (scope) scope.hasTree ||= treeNodes.has(node);
          else scopes.set(list.projectId, { list, hasTree: treeNodes.has(node) });
        }
        const lists = [...scopes.values()].map(({ list }) => list);
        requireWriteKeys(writeKeysForLists(lists));
        const access = await scopeAccess(db, envelope.projectId, envelope.accountId);
        if (lists.some(({ projectId }) => !canPress(access, projectId, "restore")))
          throw new DraftListPressDenied("Draft list not available for this action");
        const restored = await restoredParts(tx(), pressed.commandId);
        for (const id of await takeBack(envelope, restored, turn)) documents.add(id);
        for (const { list, hasTree } of scopes.values()) {
          if (!hasTree) continue;
          await undoDiscardTree(
            envelope,
            list,
            pressed.commandId,
            draft,
            pressed.trashed ?? [],
            tree,
          );
        }
        return { documents, tree };
      },
    );
  }

  async function undo(command: PressUndoCommand): Promise<PressUndoResult> {
    const { envelope, pressCommandId } = command;
    const pressId = pressCommandId as CommandId;
    const answer = (documents: Set<string>, tree: Set<string>): PressUndoResult => ({
      status: "unpressed",
      commandId: envelope.commandId as CommandId,
      pressCommandId: pressId,
      documents: [...documents].sort() as DocumentId[],
      tree: [...tree].sort(),
    });
    const original = await storedPress(envelope, pressId);
    const action = original?.result;
    if (original && action?.verdict === "restore") {
      return runDocumentCommand(db, envelope, async () => {
        const { documents, tree } = await undoRestore(envelope, action);
        deps.usage?.pressUndone({
          projectId: envelope.projectId,
          verdict: action.verdict,
          pressedAt: original.pressedAt,
          documentIds: [...documents] as DocumentId[],
        });
        return answer(documents, tree);
      });
    }
    return runDocumentCommand(db, envelope, async () => {
      const stored = await storedPress(envelope, pressId);
      const pressed = stored?.result;
      if (!stored || !pressed || pressed.verdict === "restore") return answer(new Set(), new Set());
      const [trees, texts] = await Promise.all([
        tx().select().from(applyCommandTrees).where(eq(applyCommandTrees.commandId, pressId)),
        tx().select().from(pressChanges).where(eq(pressChanges.commandId, pressId)),
      ]);
      const draftIds = [
        ...new Set([
          ...trees.map(({ draftId }) => draftId as DraftId),
          ...texts.map(({ draftId }) => draftId as DraftId),
          ...(await partsOf(pressed.scope)).map(({ draft }) => draft),
        ]),
      ]
        .sort()
        .reverse();

      const itemNodes = pressed.items.filter(({ tree }) => tree).map(({ node }) => node);
      const listOf = await treeListsOfNodes(tx(), [
        ...itemNodes,
        ...texts.map((row) => row.documentId),
      ]);
      const treeProjects = new Set(
        itemNodes.flatMap((node) => {
          const list = listOf.get(node);
          return list?.kind === "project" ? [list.projectId] : [];
        }),
      );
      const affected = new Map<string, DraftTreeList>();
      for (const list of listOf.values())
        if (list.kind === "project") affected.set(list.projectId, list);
      const lists = usesAllLists(pressed)
        ? [...affected.values()]
        : (await targetLists(envelope, pressed)).map(({ list }) => list);

      return mutateLists(lists, envelope, draftIds, async (): Promise<PressUndoResult> => {
        if (usesAllLists(pressed) && lists.length) {
          const access = await scopeAccess(db, envelope.projectId, envelope.accountId);
          if (lists.some(({ projectId }) => !canPress(access, projectId, pressed.verdict)))
            throw new DraftListPressDenied("Draft list not available for this action");
        }
        const by = userActor(envelope.accountId);
        const author = { press: envelope.commandId };
        const living = await livingDrafts(draftIds, envelope);
        const documents = new Set<string>();
        const tree = new Set<string>();
        const appliedDrafts = new Set(trees.map(({ draftId }) => draftId));
        const treeLists = lists.filter(({ projectId }) => treeProjects.has(projectId));
        for (const draft of draftIds) {
          if (!living.has(draft)) continue;
          for (const row of texts.filter((one) => one.draftId === draft)) {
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
          for (const list of treeLists) {
            if (pressed.verdict === "discard") {
              await undoDiscardTree(envelope, list, pressId, draft, pressed.trashed ?? [], tree);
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
        deps.usage?.pressUndone({
          projectId: envelope.projectId,
          verdict: pressed.verdict,
          pressedAt: stored.pressedAt,
          documentIds: [...documents] as DocumentId[],
        });
        return answer(documents, tree);
      });
    });
  }

  return { press, undo, reverseTurnDrafts };
}
