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
import type {
  PressAction,
  PressResult,
  PressUndoResult,
  SkippedPressList,
} from "@meridian/contracts/drafts";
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
import { type TreeListStore, writeKeysForLists } from "../../tree/index.js";
import type { TreeCut } from "../domain/press.js";
import { markFork } from "../rooms/postgres-document-rooms.js";
import { createApplyTreeOperations } from "./drizzle-apply-tree.js";
import { runDocumentCommand } from "./drizzle-document-commands.js";
import { type ReceiptWrite, recordDocumentEdit } from "./drizzle-document-edits.js";
import { scopeAccess } from "./drizzle-draft-list-scopes.js";
import { type DraftTreeList, listsHoldingDrafts, treeCommand } from "./drizzle-draft-tree-lists.js";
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

export type PressUndoCommand = { envelope: CommandEnvelope; pressCommandId: string };

export type PressStore = {
  press(command: PressCommand): Promise<PressResult>;
  undo(command: PressUndoCommand): Promise<PressUndoResult>;
};

type ReviewAction = Exclude<PressAction, { verdict: "restore" }>;
type PressList = { list: DraftTreeList; id: string };
type PressPermission = "canApply" | "canDiscard";
type ListSelection = { targets: PressList[]; skippedLists: SkippedPressList[] };
type PressAccess = Awaited<ReturnType<typeof scopeAccess>>;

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

  async function textDocuments(part: DraftPart, listId: string): Promise<DocumentId[]> {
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

  async function restoreTargets(
    envelope: CommandEnvelope,
    turn: TurnId,
    drafts: readonly DraftId[],
  ) {
    const [access, living] = await Promise.all([
      accessOf(envelope),
      livingDrafts(drafts, envelope),
    ]);
    const parts = await Promise.all(
      drafts
        .filter((id) => living.has(id))
        .map(async (draftId) => ({
          draftId,
          projects: await listsTouchedByTurn(tx(), turn, draftId),
        })),
    );
    const candidates = await projectLists([
      ...new Set(parts.flatMap(({ projects }) => projects.map(({ projectId }) => projectId))),
    ]);
    const { targets, skippedLists } = selectLists(candidates, access, "canDiscard");
    const byProject = new Map(targets.map((target) => [target.list.projectId, target.list]));
    return {
      skippedLists,
      targets: parts.flatMap(({ draftId, projects }) =>
        projects.flatMap(({ projectId }) => {
          const list = byProject.get(projectId);
          return list ? [{ draftId, list }] : [];
        }),
      ),
    };
  }

  async function restoreTurn(envelope: CommandEnvelope, turn: TurnId, drafts: readonly DraftId[]) {
    const documents: { documentId: DocumentId; draftId: DraftId }[] = [];
    const tree = new Set<DocumentId>();
    const trashed = new Set<string>();
    const { targets, skippedLists } = await restoreTargets(envelope, turn, drafts);
    return mutateLists(
      targets.map(({ list }) => list),
      envelope,
      drafts,
      async () => {
        for (const { draftId, list } of targets) {
          const plan = await restorePlan(tx(), deps.treeLists, turn, draftId, list);
          const result = await restoreDraft(envelope, list, draftId, plan);
          for (const documentId of result.documents) documents.push({ documentId, draftId });
          for (const node of result.had) tree.add(node);
          for (const node of result.trashed) trashed.add(node);
        }
        return { documents, tree, trashed, skippedLists };
      },
    );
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

  function accessOf({ projectId, accountId }: CommandEnvelope) {
    return scopeAccess(db, projectId, accountId);
  }

  function selectLists(
    candidates: readonly PressList[],
    access: PressAccess,
    permission: PressPermission,
    requiredId?: string,
  ): ListSelection {
    const targets: PressList[] = [];
    const skippedLists: SkippedPressList[] = [];
    for (const target of candidates) {
      const rights = access.get(target.list.projectId);
      if (rights?.[permission]) targets.push(target);
      else skippedLists.push({ listId: target.id, reason: rights ? "read-only" : "unavailable" });
    }
    if (requiredId && candidates.length === 0)
      skippedLists.push({ listId: requiredId, reason: "unavailable" });
    return { targets, skippedLists };
  }

  async function projectLists(projects: readonly ProjectId[]): Promise<PressList[]> {
    if (!projects.length) return [];
    const rows = await tx()
      .select({ id: treeLists.id, projectId: treeLists.projectId })
      .from(treeLists)
      .where(inArray(treeLists.projectId, projects))
      .orderBy(asc(treeLists.projectId));
    return rows.flatMap(({ id, projectId }) =>
      projectId ? [{ id, list: { kind: "project", projectId } }] : [],
    );
  }

  async function explicitList(id: string): Promise<PressList[]> {
    const [row] = await tx()
      .select({ projectId: treeLists.projectId })
      .from(treeLists)
      .where(eq(treeLists.id, id));
    return row?.projectId ? [{ id, list: { kind: "project", projectId: row.projectId } }] : [];
  }

  function reviewPermission(verdict: ReviewAction["verdict"]): PressPermission {
    return verdict === "apply" ? "canApply" : "canDiscard";
  }

  async function reviewLists(
    envelope: CommandEnvelope,
    action: ReviewAction,
    holding: readonly DraftId[],
  ): Promise<ListSelection> {
    const [access, candidates] = await Promise.all([
      accessOf(envelope),
      action.listId
        ? explicitList(action.listId)
        : usesAllLists(action)
          ? listsHoldingDrafts(tx(), holding).then((lists) =>
              projectLists(lists.map(({ projectId }) => projectId)),
            )
          : projectLists([envelope.projectId]),
    ]);
    return selectLists(candidates, access, reviewPermission(action.verdict), action.listId);
  }

  async function forkLists(envelope: CommandEnvelope, action: ReviewAction): Promise<PressList[]> {
    if (!usesAllLists(action)) return (await reviewLists(envelope, action, [])).targets;
    const access = await accessOf(envelope);
    const lists = await projectLists([...access.keys()]);
    return selectLists(lists, access, reviewPermission(action.verdict)).targets;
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
    const answer = (
      documents: Set<string>,
      tree: Set<string>,
      trashed: string[],
      skippedLists: SkippedPressList[],
    ): PressResult => ({
      status: "pressed",
      commandId: envelope.commandId as CommandId,
      ...action,
      documents: [...documents].sort() as DocumentId[],
      items: [...tree].sort().map((node) => ({ node, tree: true as const })),
      ...(trashed.length > 0 ? { trashed } : {}),
      ...(skippedLists.length > 0 ? { skippedLists } : {}),
    });

    if (request.verdict === "restore") {
      const { turn, draft } = request.scope;
      const { targets } = await restoreTargets(envelope, turn, [draft]);
      return runDocumentCommand(
        db,
        envelope,
        async () => {
          const restored = await restoreTurn(envelope, turn, [draft]);
          return answer(
            new Set(restored.documents.map(({ documentId }) => documentId)),
            restored.tree,
            [...restored.trashed],
            restored.skippedLists,
          );
        },
        undefined,
        writeKeysForLists(targets.map(({ list }) => list)),
      );
    }
    const { scope } = request;
    const [parts, forks] = await Promise.all([partsOf(scope), forkLists(envelope, request)]);
    const draftIds = parts.map(({ draft }) => draft);
    await saveLoadedForks(
      draftIds,
      forks.map(({ id }) => id),
    );
    const before = usesAllLists(request)
      ? (await reviewLists(envelope, request, draftIds)).targets
      : forks;

    return runDocumentCommand(
      db,
      envelope,
      async () => {
        const parts = await partsOf(scope);
        const living = await livingDrafts(
          parts.map(({ draft }) => draft),
          envelope,
        );
        const { targets, skippedLists } = await reviewLists(envelope, request, [...living]);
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
                      view: ([{ writer }]) =>
                        hasDiscardableRecords(writer.doc, part.draft, discard),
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
            return answer(documents, tree, [...trashed], skippedLists);
          },
        );
      },
      undefined,
      writeKeysForLists(before.map(({ list }) => list)),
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

  async function affectedLists(envelope: CommandEnvelope, pressed: PressResult) {
    const treeNodes = pressed.items
      .filter(({ tree }) => tree)
      .map(({ node }) => node as DocumentId);
    const nodes = [...new Set([...pressed.documents, ...treeNodes])];
    const [access, rows] = await Promise.all([
      accessOf(envelope),
      nodes.length === 0
        ? []
        : tx()
            .select({ node: treeNodeIds.id, id: treeLists.id, projectId: treeLists.projectId })
            .from(treeNodeIds)
            .innerJoin(treeLists, eq(treeLists.id, treeNodeIds.listId))
            .where(inArray(treeNodeIds.id, nodes))
            .orderBy(asc(treeLists.id)),
    ]);
    const byNode = new Map<string, string>();
    const candidates = new Map<string, PressList>();
    for (const { node, id, projectId } of rows) {
      if (!projectId) continue;
      byNode.set(node, id);
      candidates.set(id, { id, list: { kind: "project", projectId } });
    }
    const { targets, skippedLists } = selectLists(
      [...candidates.values()],
      access,
      pressed.verdict === "restore" ? "canDiscard" : reviewPermission(pressed.verdict),
    );
    const allowed = new Set(targets.map(({ id }) => id));
    const hasAccess = (node: string) => {
      const id = byNode.get(node);
      return id !== undefined && allowed.has(id);
    };
    const treeIds = new Set(treeNodes.map((node) => byNode.get(node)));
    return { targets, skippedLists, hasAccess, trees: targets.filter(({ id }) => treeIds.has(id)) };
  }

  async function undo({ envelope, pressCommandId }: PressUndoCommand): Promise<PressUndoResult> {
    const pressId = pressCommandId as CommandId;
    const original = await storedPress(envelope, pressId);
    const before = original && (await affectedLists(envelope, original.result));
    return runDocumentCommand(
      db,
      envelope,
      async () => {
        const stored = original ?? (await storedPress(envelope, pressId));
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
        if (!stored) return answer();
        const pressed = stored.result;
        const affected = await affectedLists(envelope, pressed);
        const [trees, texts, parts] =
          pressed.verdict === "restore"
            ? [[], [], [{ draft: pressed.scope.draft }]]
            : await Promise.all([
                tx()
                  .select({ draftId: applyCommandTrees.draftId })
                  .from(applyCommandTrees)
                  .where(eq(applyCommandTrees.commandId, pressId)),
                tx().select().from(pressChanges).where(eq(pressChanges.commandId, pressId)),
                partsOf(pressed.scope),
              ]);
        const living = await livingDrafts(
          [
            ...new Set([
              ...parts.map(({ draft }) => draft),
              ...trees.map(({ draftId }) => draftId as DraftId),
              ...texts.map(({ draftId }) => draftId as DraftId),
            ]),
          ],
          envelope,
        );
        return mutateLists(
          affected.targets.map(({ list }) => list),
          envelope,
          [...living],
          async () => {
            if (pressed.verdict === "restore") {
              const { draft, turn } = pressed.scope;
              if (living.has(draft)) {
                const parts = (await restoredParts(tx(), pressId)).filter(({ documentId }) =>
                  affected.hasAccess(documentId),
                );
                for (const id of await takeBack(envelope, parts, turn)) documents.add(id);
                for (const { list } of affected.trees)
                  await undoDiscardTree(
                    envelope,
                    list,
                    pressId,
                    draft,
                    pressed.trashed ?? [],
                    tree,
                  );
              }
            } else {
              const by = userActor(envelope.accountId);
              const author = { press: envelope.commandId };
              const appliedDrafts = new Set(trees.map(({ draftId }) => draftId));
              for (const draft of [...living].sort().reverse()) {
                for (const row of texts) {
                  if (row.draftId !== draft || !affected.hasAccess(row.documentId)) continue;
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
                for (const { list } of affected.trees) {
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
              pressedAt: stored.pressedAt,
              documentIds: [...documents],
            });
            return answer(affected.skippedLists);
          },
        );
      },
      undefined,
      writeKeysForLists(before ? before.targets.map(({ list }) => list) : []),
    );
  }

  return { press, undo, reverseTurnDrafts };
}
