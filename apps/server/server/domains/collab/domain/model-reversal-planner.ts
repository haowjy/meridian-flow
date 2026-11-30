import type { StoredDelta } from "@meridian/agent-edit/integration";
import { captureDelta, undoInRooms } from "@meridian/agent-edit/integration";
import { type DocumentRoom, loroRoomName } from "@meridian/contracts/protocol";
import {
  changedBlocks,
  editSince,
  encodeChanges,
  holdsEdit,
  type RoomDocs,
  readDocument,
  type StoredEdit,
} from "@meridian/document-model";
import { nodeOf } from "@meridian/loro-prosemirror";
import { inverseSchema } from "./edit-excerpt.js";
import { partKey as key } from "./inverse-actions.js";
import { type Entry, entries, inspectionActions } from "./model-inverse-selection.js";
import type {
  InverseDocument,
  StoredInversePart,
  TurnInverseQuery,
  TurnInverseReadQuery,
} from "./turn-inverse-service.js";

export type ModelInverseQuery = TurnInverseQuery & { model: true };

export type UndoablePart = StoredInversePart & { edit: NonNullable<StoredInversePart["edit"]> };
export const undoable = (part: StoredInversePart): part is UndoablePart => part.edit !== null;

export type TakenRoom = {
  room: DocumentRoom;
  batch: Uint8Array;
  parts: UndoablePart[];
  model?: { delta: StoredDelta | null; edit: StoredEdit };
  inManuscript: boolean;
};

export function createReversalPlanner(document: InverseDocument, query: TurnInverseReadQuery) {
  const own = entries(document.history, query.threadId);
  const actions = inspectionActions(document.history, own);
  const poppableByTurn = new Map<string, Set<string>>();
  type TextFailure = "draft_archived" | "document_deleted";
  type TextOmission = {
    ordinal: number;
    cause: "already_removed" | "compacted" | "draft_archived";
  };
  const takenBy = (part: StoredInversePart) => actions.actions.byPart.get(key(part));
  const taken = (part: StoredInversePart) => takenBy(part) !== undefined;
  const capturedRoom = (room: DocumentRoom) => {
    const captured = document.rooms.get(loroRoomName(room));
    if (!captured) throw new Error("A part's room is not among the capture's rooms");
    return captured;
  };
  const bound = query.model ? query.principal?.agent : null;
  const closed = (part: StoredInversePart) =>
    capturedRoom(part.room).closed !== null &&
    !(part.room.kind === "fork" && bound?.draftOwner.draftId === part.room.draftId);
  const unavailable = (part: StoredInversePart) => {
    if (taken(part)) return "already_removed" as const;
    const docs = capturedRoom(part.room).docs;
    return !part.edit || (docs && !holdsEdit(docs, part.edit)) ? ("compacted" as const) : null;
  };
  const by = query.model && query.turnId ? { turn: query.turnId } : undefined;
  const takeOut = (parts: readonly StoredInversePart[]) => {
    const held = parts.filter(undoable);
    if (!document.copies) return { taken: held, compacted: 0, rooms: [] as TakenRoom[] };
    const docsOf = (room: DocumentRoom) => capturedRoom(room).docs as RoomDocs;
    const before = new Map<
      string,
      {
        since: ReturnType<RoomDocs["shownVersion"]>;
        blocks: ReturnType<typeof blocksIn> | null;
        pending: Set<string> | null;
      }
    >();
    for (const { room } of held) {
      const name = loroRoomName(room);
      if (before.has(name)) continue;
      const docs = docsOf(room);
      before.set(name, {
        since: docs.shownVersion(),
        blocks: query.model ? blocksIn(docs) : null,
        pending: room.kind === "fork" ? pendingBlocks(docs) : null,
      });
    }
    const undone = undoInRooms(held, docsOf, by);
    const went = held.filter((part) => !undone.compacted.has(part));
    const rooms = undone.rooms.map(({ room, changes }): TakenRoom => {
      const name = loroRoomName(room);
      const docs = docsOf(room);
      const was = before.get(name);
      const written = [...new Set(changes.map((change) => change.key))];
      return {
        room,
        batch: encodeChanges(changes),
        parts: went.filter((part) => loroRoomName(part.room) === name),
        ...(was?.blocks
          ? {
              model: {
                delta: captureDelta(was.blocks, blocksIn(docs)),
                edit: editSince(docs, was.since, written),
              },
            }
          : {}),
        inManuscript: Boolean(
          was?.pending && [...pendingBlocks(docs)].some((id) => !was.pending?.has(id)),
        ),
      };
    });
    return { taken: rooms.length ? went : [], compacted: undone.compacted.size, rooms };
  };

  function textSelection(entry: Entry) {
    const selection: StoredInversePart[] = [];
    const partial: TextOmission[] = [];
    for (const original of [...entry.parts].sort((a, b) => b.id - a.id)) {
      if (closed(original)) return { selection, partial, refusal: "draft_archived" as const };
      const cause = unavailable(original);
      if (!cause) selection.push(original);
      else partial.push({ ordinal: original.ordinal, cause });
    }
    return { selection, partial, refusal: null };
  }
  function textPlan(entry: Entry, direction: "undo" | "revert") {
    if (document.removal) return { failure: "document_deleted" as const };
    const selected = direction === "revert" ? revertSelection(entry) : textSelection(entry);
    if ("refusal" in selected && selected.refusal)
      return { failure: selected.refusal as TextFailure };
    return {
      actionKind: direction,
      selection: selected.selection,
      omissions: "partial" in selected ? selected.partial : selected.skipped,
    };
  }
  function turnTextPlan(entry: Entry, phase: "offer" | "apply") {
    if (document.removal) return null;
    const actionKind = poppableForTurn(query).has(entry.id)
      ? ("undo" as const)
      : ("revert" as const);
    return {
      actionKind,
      selection: phase === "offer" ? entry.parts.filter((part) => !closed(part)) : entry.parts,
    };
  }
  function poppableForTurn(turn: TurnInverseReadQuery) {
    const turnKey = `${turn.threadId}:${turn.turnId ?? ""}`;
    const cached = poppableByTurn.get(turnKey);
    if (cached) return cached;
    const poppable = new Set<string>();
    for (const entry of actions.stack) {
      const belongsToTurn = entry.parts.some(
        (part) => part.threadId === turn.threadId && part.turnId === turn.turnId,
      );
      if (!belongsToTurn) break;
      poppable.add(entry.id);
    }
    poppableByTurn.set(turnKey, poppable);
    return poppable;
  }
  function revertSelection(entry: Entry) {
    const skipped: TextOmission[] = [];
    const selection: StoredInversePart[] = [];
    for (const part of entry.parts) {
      const reason = closed(part) ? ("draft_archived" as const) : unavailable(part);
      if (reason) skipped.push({ ordinal: part.ordinal, cause: reason });
      else selection.push(part);
    }
    return { selection, skipped };
  }
  return { own, actions, textPlan, turnTextPlan, takenBy, takeOut, unavailable };
}

const blocksIn = (docs: RoomDocs) =>
  readDocument(docs).map((block) => nodeOf(inverseSchema, block));

const pendingBlocks = (docs: RoomDocs) =>
  new Set(changedBlocks(docs).flatMap((change) => change.blocks));
