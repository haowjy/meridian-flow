import {
  type AgentEditRooms,
  type AgentWriteRecord,
  agentEditRooms,
  type WriteContext,
} from "@meridian/agent-edit/integration";
import type {
  DocumentId,
  DraftId,
  EditOrigin,
  LinkView,
  ThreadId,
  TurnId,
  UserId,
} from "@meridian/contracts";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import { type Database, threads, turns } from "@meridian/database";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import type { DocCursor } from "@meridian/loro-prosemirror";
import { eq } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDb,
  runAfterDrizzleCommit,
} from "../../../shared/drizzle-transaction.js";
import { agentRoomFor } from "./drizzle-agent-room.js";
import { recordDocumentEdit } from "./drizzle-document-edits.js";

export type AgentCarets = {
  place(threadId: string, room: DocumentRoom, caret: DocCursor | null): void;
};

export function createAgentEditHost(input: {
  db: Database;
  rooms: DocumentRooms<DrizzleDb>;
  carets: AgentCarets;
}): {
  rooms: AgentEditRooms;
  roomFor(documentId: string, view: LinkView): Promise<DocumentRoom>;
  authorOfTurn(turnId: string): Promise<string | null>;
} {
  const db = () => currentDrizzleDb(input.db);
  const roomFor = (documentId: string, view: LinkView) => agentRoomFor(db(), documentId, view);
  return {
    roomFor,
    rooms: agentEditRooms(input.rooms, {
      roomFor: (documentId, context) => roomFor(documentId, viewOf(context)),
      transaction: db,
      origin: "server:agent",
      recordWrite,
      wrote({ threadId, room, actor }, caret) {
        // After the room's own after-commit import, so the batch reaches a tab before the caret.
        if (actor.kind === "agent")
          runAfterDrizzleCommit(() => input.carets.place(threadId, room, caret));
      },
    }),
    async authorOfTurn(turnId) {
      const [row] = await db()
        .select({ ref: threads.ref })
        .from(turns)
        .innerJoin(threads, eq(threads.id, turns.threadId))
        .where(eq(turns.id, turnId as TurnId));
      return row?.ref ? `agent (${row.ref})` : null;
    },
  };
}

const viewOf = (context: WriteContext): LinkView => context.linkView ?? { kind: "live" };

const originOf = (room: DocumentRoom, view: LinkView): EditOrigin => {
  if (room.kind === "fork") return { kind: "fork", draftId: room.draftId };
  return view.kind === "draft"
    ? { kind: "live", draftId: view.draftId as DraftId }
    : { kind: "live" };
};

async function recordWrite(
  tx: DrizzleDb,
  record: AgentWriteRecord,
  context: WriteContext,
): Promise<void> {
  const { actor } = record;
  await recordDocumentEdit(tx, {
    documentId: record.documentId as DocumentId,
    threadId: record.threadId as ThreadId,
    turnId: (record.turnId as TurnId | null) ?? null,
    responseId: record.authoringResponseId ?? null,
    toolCallId: record.toolCallId ?? null,
    actor: actor.kind === "agent" ? "agent" : actor.kind === "human" ? "human" : "system",
    wId: record.wId,
    actorUserId: actor.kind === "human" ? (actor.userId as UserId) : null,
    receipts: [
      {
        origin: originOf(record.room, viewOf(context)),
        delta: record.delta,
        write: { edit: record.edit },
      },
    ],
  });
}
