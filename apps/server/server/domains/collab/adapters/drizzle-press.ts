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
import { isReservedCommentPath, parseDraftItemKey } from "@meridian/contracts";
import {
  type PressAction,
  type PressResult,
  type PressUndoResult,
  pressDrafts,
  type SkippedPressList,
} from "@meridian/contracts/drafts";
import { type DocumentRoom, loroRoomName, parseLoroRoomName } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { commands, documentForks, treeLists, treeNodeIds, turns } from "@meridian/database/schema";
import {
  applyBlocks,
  type ChangeSelection,
  COMMENT_STYLE_PREFIX,
  changedBlocks,
  type DocChange,
  decodeEnvelope,
  discardBlocks,
  editSince,
  encodeChanges,
  type RoomDocs,
  type RoomVersion,
  readDocument,
  type ShapeBlock,
  selectChanges,
} from "@meridian/document-model";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import { nodeOf } from "@meridian/loro-prosemirror";
import { walkLinkOccurrences } from "@meridian/markup/links";
import {
  type DeleteRecord,
  discardedBy,
  LIVE,
  listRecords,
  pathOf,
  pendingRecords,
  restoreDiscard,
  takeBackAll,
  undoApply,
  userActor,
} from "@meridian/project-tree";
import { and, eq, inArray } from "drizzle-orm";
import type { LoroDoc } from "loro-crdt";
import type { Schema } from "prosemirror-model";
import type { CommandEnvelope } from "../../../shared/commands/command-record.js";
import { documentLinkTargets } from "../../../shared/document-link-meanings.js";
import {
  assertOutsideTransaction,
  currentDrizzleDb,
  type DrizzleDb,
  requireWriteKeys,
  runAfterDrizzleCommit,
} from "../../../shared/drizzle-transaction.js";
import type { WorkProjectionMutation } from "../../projects/index.js";
import type { TreeList, TreeListStore } from "../../tree/index.js";
import type { AgentTreeHistory } from "../contracts.js";
import { markFork } from "../rooms/postgres-document-rooms.js";
import { createApplyTreeOperations } from "./drizzle-apply-tree.js";
import { runDocumentCommand } from "./drizzle-document-commands.js";
import { type ReceiptWrite, recordDocumentEdit } from "./drizzle-document-edits.js";
import { scopeAccess } from "./drizzle-draft-list-scopes.js";
import {
  type DraftTreeList,
  treeCommand,
  treeListLocationsOfNodes,
} from "./drizzle-draft-tree-lists.js";
import {
  admit,
  livingDrafts,
  type PressPlan,
  type ReviewAction,
  reviewLists,
} from "./drizzle-press-plan.js";
import {
  commandParts,
  draftsTouchedByTurn,
  pendingOfTurn,
  type ReceiptPart,
  readRooms,
  replyParts,
  replyTreeParts,
  replyUndoCommand,
} from "./drizzle-reply-receipts.js";
import { discardTreeRecords } from "./drizzle-work-tree-discard.js";
import type { UsageEvents } from "./usage-events.js";

type ReplyScope = Extract<PressAction["scope"], { kind: "turn" }>;
export type PressWork = (scope: ReplyScope, redo?: readonly number[]) => Promise<number[]>;

export type PressCommand = {
  envelope: CommandEnvelope;
  request: PressAction;
  work?: PressWork;
};

export type PressUndoCommand = {
  envelope: CommandEnvelope;
  pressCommandId: string;
  work?: PressWork;
};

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
    schema: Schema;
    treeLists: Pick<TreeListStore, "read" | "submit">;
    onCommitted(documentId: DocumentId): Promise<void>;
    notice?: import("../domain/reversal-notices.js").TurnInverseNoticePort;
    treeHistory: Pick<AgentTreeHistory, "recordAgentTreeChange">;
    usage?: Pick<UsageEvents, "pressUndone">;
  },
) {
  const tx = () => currentDrizzleDb(db);
  const treeHalf = createApplyTreeOperations({
    treeLists: deps.treeLists,
    onCommitted: deps.onCommitted,
  });

  async function textDocuments(draft: DraftId, listId: string): Promise<DocumentId[]> {
    const rows = await tx()
      .select({ documentId: documentForks.documentId })
      .from(documentForks)
      .innerJoin(treeNodeIds, eq(treeNodeIds.id, documentForks.documentId))
      .where(
        and(
          eq(documentForks.draftId, draft),
          eq(treeNodeIds.listId, listId),
          eq(documentForks.pending, true),
        ),
      );
    return rows.map((row) => row.documentId as DocumentId).sort();
  }

  async function includeLinkedCreates(
    list: DraftTreeList,
    draftId: DraftId,
    chosen: Map<DocumentId, ChangeSelection>,
    pendingText: ReadonlySet<DocumentId>,
    treeSelection: Set<DocumentId>,
  ) {
    const { created, commentDocs } = await deps.treeLists.read({
      lists: [list],
      view: ([{ writer }]) => {
        const draft = writer.view({ draft: draftId });
        const live = writer.view(LIVE);
        const created = new Set(
          pendingRecords(writer.doc, draftId).flatMap((record) =>
            record.type === "create" &&
            record.kind === "document" &&
            draft.nodes.get(record.node)?.trashed === false &&
            !live.nodes.has(record.node)
              ? [record.node as DocumentId]
              : [],
          ),
        );
        const commentDocs = new Set<DocumentId>();
        for (const [nodeId, node] of draft.nodes) {
          if (node.kind === "document" && isReservedCommentPath(pathOf(draft, node))) {
            commentDocs.add(nodeId as DocumentId);
          }
        }
        return { created, commentDocs };
      },
    });
    if (!created.size) return;
    const commentMarkIds = (blocks: readonly ShapeBlock[]): DocumentId[] =>
      blocks.flatMap((block) =>
        block.kind === "container"
          ? commentMarkIds(block.children)
          : block.inline.flatMap((item) =>
              Object.entries(item.marks).flatMap(([key, value]) =>
                key.startsWith(COMMENT_STYLE_PREFIX) && value
                  ? [key.slice(COMMENT_STYLE_PREFIX.length) as DocumentId]
                  : [],
              ),
            ),
      );
    // A selected change in a newly created file needs that file's placement too.
    for (const [id, selection] of chosen) {
      if (created.has(id)) treeSelection.add(id);
      if (commentDocs.has(id)) continue;
      const room = await deps.rooms.read({ kind: "fork", draftId, documentId: id });
      try {
        const selected = new Set(
          selectChanges(changedBlocks(room), selection).flatMap(({ blocks }) => blocks),
        );
        const visit = (blocks: readonly ShapeBlock[]): ShapeBlock[] =>
          blocks.flatMap((block) =>
            selected.has(block.id)
              ? [block]
              : block.kind === "container"
                ? visit(block.children)
                : [],
          );
        const selectedBlocks = visit(readDocument(room));
        const blocks = selectedBlocks.map((block) => nodeOf(deps.schema, block));
        const refs = walkLinkOccurrences(blocks).map(({ attrs }) => attrs.ref);
        const targets = await documentLinkTargets(tx(), { kind: "draft", draftId }, refs);
        for (const target of new Set([...targets.values(), ...commentMarkIds(selectedBlocks)])) {
          if (!created.has(target)) continue;
          treeSelection.add(target);
          if (pendingText.has(target) && !chosen.has(target)) chosen.set(target, "all");
        }
      } finally {
        room.free();
      }
    }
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
    edit = verdict === "apply" ? applyBlocks : discardBlocks,
  ): Promise<boolean> {
    const room = { kind: "fork" as const, draftId: draft, documentId };
    const copy = await deps.rooms.read(room);
    try {
      const by = { press: envelope.commandId };
      const pressed = edit(copy, selection, { by });
      const committed = await commitCopy(room, pressed);
      await markFork(tx(), room, copy);
      const receipts: ReceiptWrite["receipts"] = [
        ...pressed.edits.live.map((edit) => ({
          origin: { kind: "live" as const, draftId: draft },
          write: { edit },
        })),
        ...pressed.edits.fork.map((edit) => ({
          origin: { kind: "fork" as const, draftId: draft },
          write: { edit },
        })),
      ];
      if (receipts.length)
        await recordDocumentEdit(tx(), {
          documentId,
          actor: "human",
          actorUserId: envelope.accountId,
          kind: verdict,
          actionId: envelope.commandId,
          commandId: envelope.commandId,
          receipts,
        });
      return committed;
    } finally {
      copy.free();
    }
  }

  async function takeBack(
    envelope: CommandEnvelope,
    parts: readonly ReceiptPart[],
    turn: ReplyScope | null,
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
      const receipts = new Map<DocumentId, ReceiptWrite["receipts"]>();
      const liveUpdates = new Map<DocumentId, Uint8Array>();
      const order = [...rooms].sort(
        ([a], [b]) => Number(copies.get(a)?.draft) - Number(copies.get(b)?.draft),
      );
      for (const [name, { forward, since }] of order) {
        const copy = copies.get(name) as RoomDocs;
        const here = parts.filter((part) => loroRoomName(part.room) === name);
        const { room, documentId, origin } = here[0] as ReceiptPart;
        const liveUpdate = liveUpdates.get(documentId);
        if (copy.live && liveUpdate) copy.live.importBatch(decodeEnvelope(liveUpdate));
        const undone = undoInRooms(here, () => copy, { press: envelope.commandId });
        const changes = undone.rooms[0]?.changes ?? [];
        const written = [...forward, ...changes];
        if (room.kind === "fork") {
          await commitCopy(room, { live: [], fork: written });
          await markFork(tx(), room, copy);
        } else if (written.length) {
          const batch = encodeChanges(written);
          liveUpdates.set(documentId, batch);
          await deps.rooms.commit(tx(), room, batch, ORIGIN);
        }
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
          threadId: turn?.thread,
          turnId: turn?.turn,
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

  async function takeBackLiveTree(
    envelope: CommandEnvelope,
    parts: ReplyTreeParts,
    plan: PressPlan,
    tree: Set<string>,
    kind: "undo" | "redo",
  ) {
    const byList = new Map<string, { list: TreeList; batch: ReplyTreeParts[number][] }>();
    for (const part of parts) {
      if (part.draftId) continue;
      const target = plan.nodes.get(part.nodeId);
      if (!target) continue;
      const group = byList.get(target.id) ?? { list: target.list, batch: [] };
      group.batch.push(part);
      byList.set(target.id, group);
    }
    for (const { list, batch } of byList.values()) {
      const { result } = await deps.treeLists.submit({
        lists: [list],
        make: ([{ writer }]) =>
          takeBackAll(
            writer,
            userActor(envelope.accountId),
            batch.flatMap(({ records }) =>
              records.toReversed().map(({ record }) => ({ id: record, view: LIVE })),
            ),
          ),
      });
      for (const part of batch) {
        const records = part.records.toReversed().flatMap(({ record }) => {
          const back = result.get(record);
          return back && typeof back !== "string" ? [{ record: back.id, node: back.node }] : [];
        });
        if (!records.length) continue;
        for (const { node } of records) tree.add(node);
        await deps.treeHistory.recordAgentTreeChange({
          subject: part.nodeId,
          op: part.op,
          threadId: part.threadId as ThreadId,
          turnId: part.turnId as TurnId,
          shownAt: part.shownAt ?? "",
          reverses: { kind, receipt: part.id },
          records,
          nodes: [...new Set(records.map(({ node }) => node))].map((nodeId) => ({
            nodeId,
            beforeAt: null,
            afterAt: null,
          })),
        });
      }
    }
  }

  async function undoReply(
    envelope: CommandEnvelope,
    scope: ReplyScope,
    plan: PressPlan,
    text: readonly ReceiptPart[],
    trees: Awaited<ReturnType<typeof replyTreeParts>>,
  ) {
    const tree = new Set<DocumentId>();
    const trashed = new Set<string>();
    const landed = new Set<string>();
    const documents = new Set<DocumentId>();
    await takeBackLiveTree(envelope, trees, plan, tree, "undo");
    for (const { list, id } of plan.targets) {
      if (list.kind !== "project") continue;
      for (const draft of plan.drafts) {
        const pending = await pendingOfTurn(tx(), deps.treeLists, scope.turn, draft, list, id);
        if (!pending.length) continue;
        const discarded = await discardTreeRecords(deps, {
          list,
          draftId: draft,
          records: pending,
          userId: envelope.accountId,
          commandId: treeCommand(envelope.commandId, draft),
          trash: true,
        });
        for (const documentId of discarded.documents) {
          landed.add(loroRoomName({ kind: "fork", draftId: draft, documentId }));
          if (await pressText(envelope, "discard", draft, documentId, "all", applyBlocks))
            documents.add(documentId);
        }
        for (const node of discarded.had) tree.add(node);
        for (const record of discarded.trashed) trashed.add(record);
      }
    }
    const parts = text.filter(
      ({ documentId, origin, room }) =>
        !landed.has(loroRoomName(room)) &&
        plan.nodes.has(documentId) &&
        (!origin.draftId || plan.drafts.includes(origin.draftId)),
    );
    const takenBack = await takeBack(envelope, parts, null);
    for (const id of takenBack) documents.add(id);
    for (const docId of new Set(
      parts
        .filter(({ origin, documentId }) => !origin.draftId && takenBack.includes(documentId))
        .map(({ documentId }) => documentId),
    ))
      await runAfterDrizzleCommit(async () => {
        await deps.notice?.record({
          docId,
          threadId: scope.thread,
          turnId: scope.turn,
          sweptContent: false,
          beforeContentRef: null,
        });
      });
    return { documents, tree, trashed };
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
    const lists = plan.targets.flatMap(({ list }) => (list.kind === "project" ? [list] : []));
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

  // A fork saves on a debounce. An acknowledged write can still have no pending row.
  async function saveLoadedForks(
    action: ReviewAction,
    access: Awaited<ReturnType<typeof scopeAccess>>,
  ) {
    assertOutsideTransaction("Saving a press's loaded forks");
    const draftIds = pressDrafts(action.scope);
    const permission = action.verdict === "apply" ? "canApply" : "canDiscard";
    const projects = [...access]
      .filter(([, rights]) => rights[permission])
      .map(([project]) => project);
    if (!projects.length || !draftIds.length) return;
    const forks = [...deps.rooms.loaded()].flatMap((name) => {
      const room = parseLoroRoomName(name);
      return room?.kind === "fork" && draftIds.includes(room.draftId) ? [room] : [];
    });
    if (!forks.length) return;
    const nodes = await tx()
      .select({ id: treeNodeIds.id })
      .from(treeNodeIds)
      .innerJoin(treeLists, eq(treeLists.id, treeNodeIds.listId))
      .where(
        and(
          inArray(treeLists.projectId, projects),
          action.listId ? eq(treeLists.id, action.listId) : undefined,
          inArray(
            treeNodeIds.id,
            forks.map(({ documentId }) => documentId),
          ),
        ),
      );
    const included = new Set(nodes.map(({ id }) => id));
    for (const room of forks) if (included.has(room.documentId)) await deps.rooms.flush(room);
  }

  async function press(command: PressCommand): Promise<PressResult> {
    const { envelope, request, work } = command;
    const access = await scopeAccess(db, envelope.projectId, envelope.accountId);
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

    if (request.verdict === "undo-reply") {
      const { scope } = request;
      const [drafts, text, tree] = await Promise.all([
        draftsTouchedByTurn(tx(), scope.turn),
        replyParts(tx(), scope.thread, scope.turn),
        replyTreeParts(tx(), scope),
      ]);
      const live = [
        ...text.filter(({ origin }) => !origin.draftId).map(({ documentId }) => documentId),
        ...liveTreeNodes(tree),
      ];
      const nodes = await treeListLocationsOfNodes(tx(), [
        ...text.map(({ documentId }) => documentId),
        ...treeNodesOf(tree),
      ]);
      const plan = admit(
        envelope,
        access,
        await livingDrafts(tx(), envelope, drafts),
        nodes.values(),
        permissionOf(nodes, live),
        nodes,
      );
      return runDocumentCommand(
        db,
        envelope,
        () =>
          mutateLists(plan, envelope, async () => {
            if (await replyUndoCommand(tx(), scope.turn))
              return answer(new Set(), new Set(), [], []);
            const undone = await undoReply(envelope, scope, plan, text, tree);
            const works = await work?.(scope);
            if (undone.documents.size || undone.tree.size || works?.length)
              await tx()
                .update(turns)
                .set({ replyUndoCommandId: envelope.commandId as CommandId })
                .where(and(eq(turns.id, scope.turn), eq(turns.threadId, scope.thread)));
            return {
              ...answer(undone.documents, undone.tree, [...undone.trashed], plan.skippedLists),
              ...(works?.length ? { works } : {}),
            };
          }),
        undefined,
        plan.writeKeys,
      );
    }

    await saveLoadedForks(request, access);
    const { scope, verdict } = request;
    const item =
      scope.kind === "change" || scope.kind === "document" ? parseDraftItemKey(scope.item) : null;
    const drafts = await livingDrafts(
      tx(),
      envelope,
      pressDrafts(scope),
      scope.kind === "work" ? scope.work : undefined,
    );
    const candidates =
      item && !request.listId
        ? [...(await treeListLocationsOfNodes(tx(), [item.documentId])).values()].filter(
            ({ list }) => list.kind === "project",
          )
        : await reviewLists(tx(), drafts, request.listId);
    const plan = admit(envelope, access, drafts, candidates, () =>
      verdict === "apply" ? "canApply" : "canDiscard",
    );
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
              if (list.kind !== "project") continue;
              const texts = await textDocuments(draftId, id);
              const chosen = new Map<DocumentId, ChangeSelection>(
                item
                  ? texts.includes(item.documentId)
                    ? [[item.documentId, selection]]
                    : []
                  : texts.map((id) => [id, "all"]),
              );
              const treeInput = {
                list,
                draftId,
                userId: envelope.accountId,
                commandId: treeCommand(envelope.commandId, draftId),
              };
              const sentToTrash = new Set<DocumentId>();
              const pickedTree = item ? new Set<DocumentId>() : undefined;
              if (item && scope.kind === "document") pickedTree?.add(item.documentId);
              if (verdict === "apply" && pickedTree)
                await includeLinkedCreates(list, draftId, chosen, new Set(texts), pickedTree);
              const treeSelection = pickedTree && [...pickedTree];
              if (verdict === "discard" && (treeSelection === undefined || treeSelection.length)) {
                const discarded = await discardTreeRecords(deps, {
                  ...treeInput,
                  trash: true,
                  documents: treeSelection,
                });
                for (const node of discarded.had) tree.add(node);
                for (const record of discarded.trashed) trashed.add(record);
                for (const documentId of discarded.documents) {
                  sentToTrash.add(documentId);
                  if (await pressText(envelope, verdict, draftId, documentId, "all", applyBlocks))
                    documents.add(documentId);
                }
              }
              const applied =
                verdict === "apply" && (treeSelection === undefined || treeSelection.length)
                  ? await treeHalf.apply({ ...treeInput, documents: treeSelection })
                  : null;
              if (applied) {
                for (const node of applied.landed) tree.add(node);
                for (const node of applied.trashed) trashed.add(node);
              }
              for (const [documentId, take] of chosen) {
                if (sentToTrash.has(documentId)) continue;
                if (await pressText(envelope, verdict, draftId, documentId, take))
                  documents.add(documentId);
              }
            }
          }
          return answer(documents, tree, [...trashed], plan.skippedLists);
        }),
      undefined,
      plan.writeKeys,
    );
  }

  function discardDeletes(doc: LoroDoc, discarded: string, trashed: readonly string[]) {
    if (!trashed.length) return [];
    const made = new Set(
      discardedBy(doc, discarded).records.flatMap((record) =>
        record.type === "create" ? [record.node] : [],
      ),
    );
    if (!made.size) return [];
    return listRecords(doc).filter(
      (record): record is DeleteRecord =>
        record.type === "delete" && trashed.includes(record.id) && made.has(record.node),
    );
  }

  async function takeBackReviewTree(
    envelope: CommandEnvelope,
    list: DraftTreeList,
    pressId: CommandId,
    draft: DraftId,
    trashed: readonly string[],
    tree: Set<string>,
  ) {
    const { result } = await deps.treeLists.submit({
      lists: [list],
      make: ([{ writer }]) => {
        const pressedHere = treeCommand(pressId, draft);
        const command = treeCommand(envelope.commandId, draft);
        if (!discardedBy(writer.doc, pressedHere).records.length) {
          const { undone, left } = undoApply(
            writer,
            pressedHere,
            userActor(envelope.accountId),
            command,
          );
          for (const record of undone) tree.add(record.node);
          return left.flatMap(({ record }) => (record.type === "create" ? [record.node] : []));
        }
        const deletes = discardDeletes(writer.doc, pressedHere, trashed);
        const restored = restoreDiscard(
          writer,
          pressedHere,
          userActor(envelope.accountId),
          draft,
          command,
          deletes.map(({ id }) => id),
        );
        const withdrawn = new Set<string>();
        if (restored !== "already") {
          for (const record of [...restored.copies, ...restored.back]) tree.add(record.node);
          for (const record of restored.back)
            if (record.type === "delete" && record.fromDraft === draft) withdrawn.add(record.node);
        }
        return deletes
          .flatMap((record) => [record.node, ...record.cascade])
          .filter((node) => !withdrawn.has(node));
      },
    });
    return result;
  }

  async function undo({
    envelope,
    pressCommandId,
    work,
  }: PressUndoCommand): Promise<PressUndoResult> {
    const pressId = pressCommandId as CommandId;
    const original = await storedPress(envelope, pressId);
    const pressed = original?.result;
    const reply = pressed?.verdict === "undo-reply" ? pressed.scope : null;
    const [replyText, liveTree] = reply
      ? await Promise.all([
          commandParts(tx(), pressId),
          replyTreeParts(tx(), { commandId: pressId }),
        ])
      : ([null, []] as const);
    const nodes = await treeListLocationsOfNodes(
      tx(),
      pressed
        ? [...pressed.documents, ...pressed.items.map(({ node }) => node), ...treeNodesOf(liveTree)]
        : [],
    );
    const live = [
      ...(replyText ?? [])
        .filter(({ origin }) => !origin.draftId)
        .map(({ documentId }) => documentId),
      ...liveTreeNodes(liveTree),
    ];
    const plan =
      pressed &&
      admit(
        envelope,
        await scopeAccess(db, envelope.projectId, envelope.accountId),
        await livingDrafts(
          tx(),
          envelope,
          reply ? await draftsTouchedByTurn(tx(), reply.turn) : pressDrafts(pressed.scope),
          pressed.scope.kind === "work" ? pressed.scope.work : undefined,
        ),
        nodes.values(),
        pressed.verdict === "apply" ? () => "canApply" : permissionOf(nodes, live),
        nodes,
      );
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
        if (!original || !pressed || !plan) return answer();
        return mutateLists(plan, envelope, async () => {
          if (reply && (await replyUndoCommand(tx(), reply.turn)) !== pressId) return answer();
          const parts = (replyText ?? (await commandParts(tx(), pressId))).filter(
            ({ documentId }) => plan.nodes.has(documentId),
          );
          const treeLists = new Set(
            pressed.items.flatMap(({ node, tree }) => {
              const target = tree ? plan.nodes.get(node) : undefined;
              return target ? [target.id] : [];
            }),
          );
          const keptLandings = new Set<string>();
          for (const draft of plan.drafts.toReversed()) {
            for (const { list, id } of plan.targets) {
              if (!treeLists.has(id)) continue;
              if (list.kind !== "project") continue;
              const kept = await takeBackReviewTree(
                envelope,
                list,
                pressId,
                draft,
                pressed.trashed ?? [],
                tree,
              );
              for (const node of kept)
                keptLandings.add(loroRoomName({ kind: "fork", draftId: draft, documentId: node }));
            }
          }
          // Work Apply can write the same Live room once for each draft. Take back each pair
          // before undoing the preceding pair so each fork keeps its own changes.
          const batches = new Map<string, ReceiptPart[]>();
          for (const part of parts) {
            const batch = batches.get(part.editId) ?? [];
            batch.push(part);
            batches.set(part.editId, batch);
          }
          for (const batch of batches.values()) {
            // Only reverse a new chapter's import if Undo also withdrew its Live placement.
            if (
              batch.some(
                ({ origin, documentId }) =>
                  origin.kind === "live" &&
                  origin.draftId &&
                  keptLandings.has(
                    loroRoomName({ kind: "fork", draftId: origin.draftId, documentId }),
                  ),
              )
            )
              continue;
            for (const id of await takeBack(envelope, batch, reply)) documents.add(id);
          }
          if (reply) {
            await takeBackLiveTree(envelope, liveTree, plan, tree, "redo");
            if (pressed.works?.length) await work?.(reply, pressed.works);
            await tx()
              .update(turns)
              .set({ replyUndoCommandId: null })
              .where(eq(turns.id, reply.turn));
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

  return { press, undo };
}

type ReplyTreeParts = Readonly<Awaited<ReturnType<typeof replyTreeParts>>>;

function treeNodesOf(parts: ReplyTreeParts) {
  return parts.flatMap(({ nodeId, records }) => [nodeId, ...records.map(({ node }) => node)]);
}

function liveTreeNodes(parts: ReplyTreeParts) {
  return treeNodesOf(parts.filter(({ draftId }) => !draftId));
}

function permissionOf(
  nodes: Awaited<ReturnType<typeof treeListLocationsOfNodes>>,
  live: readonly string[],
) {
  const lists = new Set(live.map((node) => nodes.get(node)?.id));
  return (id: string) => (lists.has(id) ? ("canApply" as const) : ("canDiscard" as const));
}
