import { editHandle, type WriteOrdinals } from "@meridian/agent-edit/integration";
import type { DocumentId, DraftId, ThreadId } from "@meridian/contracts";
import { type DocumentRoom, loroRoomName } from "@meridian/contracts/protocol";
import { type Database, documentEditParts, documentEdits, drafts } from "@meridian/database";
import type { RoomDocs, StoredEdit } from "@meridian/document-model";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { draftOwnerSql } from "../../../shared/draft-owner.js";
import {
  currentDrizzleDb,
  type DrizzleDb,
  isInCommandTransaction,
  requireWriteKeys,
  runAfterDrizzleCommit,
  runInDrizzleSavepoint,
} from "../../../shared/drizzle-transaction.js";
import { testHook } from "../../../shared/test-hooks.js";
import { documentWriteKeys } from "../../../shared/write-key-owners.js";
import {
  type FileAccess,
  FileEditRefusedError,
  type FileGrant,
  isFileAccessDenied,
  runEditAdmission,
} from "../../file-policy/index.js";
import type { WorkProjectionMutation } from "../../projects/index.js";
import type { DocumentRemovals, TreeListStore } from "../../tree/index.js";
import type { InverseStep } from "../domain/inverse-stream.js";
import type { UndoablePart } from "../domain/model-reversal-planner.js";
import {
  type CapturedRoom,
  createTurnInverseService,
  type InverseCommitted,
  type InverseDocument,
  type StoredInversePart,
  type TurnInverseQuery,
  type TurnInverseReadQuery,
  type TurnInverseStore,
} from "../domain/turn-inverse-service.js";
import { agentRoomFor } from "./drizzle-agent-room.js";
import { type ReceiptWrite, recordDocumentEdit } from "./drizzle-document-edits.js";
import { createReplyReceiptChip } from "./drizzle-reply-chip.js";
import { roomOfOrigin } from "./drizzle-reply-receipts.js";
import { createDrizzleTreeHistory } from "./drizzle-tree-history.js";

type Dependencies = {
  db: Database;
  ordinals: WriteOrdinals;
  rooms: DocumentRooms<DrizzleDb>;
  resolveDocumentUri(documentId: string): Promise<string | null>;
  resolveLastDocumentUri(documentId: string, draftId?: DraftId): Promise<string | null>;
  refreshDocument(documentId: DocumentId): Promise<void>;
  workProjection: Pick<WorkProjectionMutation, "mutate">;
  removals: DocumentRemovals;
  treeLists: Pick<TreeListStore, "read" | "submit">;
  fileAccess: Pick<
    FileAccess,
    "authorizeAt" | "authorize" | "confirmEdit" | "destinationAvailability"
  >;
};

export function createDrizzleTurnInverseService(input: Dependencies) {
  const db = () => currentDrizzleDb(input.db);
  const selectedDocuments = (query: TurnInverseReadQuery) =>
    [...new Set(query.documentIds ?? [])].sort();
  const currentRoomOf = (query: TurnInverseReadQuery, documentId: DocumentId) =>
    query.view?.kind === "draft"
      ? agentRoomFor(db(), documentId, query.view)
      : Promise.resolve(liveRoomOf(documentId));
  async function history(documentIds: DocumentId[], threadId: string) {
    if (!documentIds.length) return [];
    const rows = await db()
      .select({
        part: {
          id: documentEditParts.id,
          editId: documentEditParts.editId,
          ordinal: documentEditParts.ordinal,
          targets: documentEditParts.targets,
          delta: documentEditParts.delta,
          edit: documentEditParts.edit,
          origin: documentEditParts.origin,
        },
        edit: documentEdits,
      })
      .from(documentEditParts)
      .innerJoin(documentEdits, eq(documentEditParts.editId, documentEdits.id))
      .where(
        and(
          inArray(documentEdits.documentId, documentIds),
          or(
            eq(documentEdits.threadId, threadId as ThreadId),
            inArray(documentEdits.kind, ["undo", "revert"]),
          ),
          sql`(${documentEditParts.origin}->>'kind' = 'live' OR EXISTS (
            SELECT 1 FROM ${drafts} WHERE ${drafts.id} = ${documentEditParts.origin}->>'draftId'))`,
        ),
      )
      .orderBy(documentEditParts.id);
    return rows.map(({ part, edit }) => ({
      ...part,
      room: roomOfOrigin(part.origin, edit.documentId),
      edit: part.edit as StoredEdit | null,
      kind: edit.kind,
      actionId: edit.actionId,
      documentId: edit.documentId,
      threadId: edit.threadId,
      turnId: edit.turnId,
      responseId: edit.responseId,
      toolCallId: edit.toolCallId,
      actor: edit.actor,
      wId: edit.wId,
    }));
  }
  async function capture(
    query: TurnInverseReadQuery,
    ids: DocumentId[],
    held: RoomDocs[] | null,
  ): Promise<InverseDocument[]> {
    const parts: StoredInversePart[] = await history(ids, query.threadId);
    const partsByDocument = new Map<string, StoredInversePart[]>();
    for (const part of parts) {
      const list = partsByDocument.get(part.documentId);
      if (list) list.push(part);
      else partsByDocument.set(part.documentId, [part]);
    }
    const documents: InverseDocument[] = [];
    const removals = await input.removals.lookup(ids);
    for (const documentId of ids) {
      const removal = removals.get(documentId) ?? null;
      const room = await currentRoomOf(query, documentId);
      const history = partsByDocument.get(documentId) ?? [];
      const wanted = new Map([[loroRoomName(room), room]]);
      for (const part of history)
        if (part.threadId === query.threadId) wanted.set(loroRoomName(part.room), part.room);
      const rooms = new Map<string, CapturedRoom>();
      for (const [name, one] of wanted) {
        const availability = await input.fileAccess.destinationAvailability(
          one.kind === "fork"
            ? { kind: "draft", documentId, draftId: one.draftId }
            : { kind: "document", documentId },
          one.kind === "fork"
            ? { kind: "draft", draftId: one.draftId, ownerHandle: null }
            : { kind: "live" },
        );
        const docs = held ? await input.rooms.read(one) : undefined;
        if (docs) held?.push(docs);
        rooms.set(name, { room: one, docs, closed: availability.closed });
      }
      documents.push({
        documentId,
        uri:
          (await input.resolveDocumentUri(documentId)) ??
          query.path ??
          (await input.resolveLastDocumentUri(documentId)) ??
          documentId,
        room,
        rooms,
        removal,
        history,
        copies: held !== null,
      });
    }
    return documents;
  }
  async function afterCommit(deliveries: (() => Promise<void>)[]) {
    const deliver = async () => {
      for (const delivery of deliveries) await delivery();
    };
    await runAfterDrizzleCommit(deliver);
  }

  const store: TurnInverseStore = {
    async read(query, use) {
      const held: RoomDocs[] = [];
      try {
        return await use(await capture(query, await selectedDocuments(query), held));
      } finally {
        for (const docs of held) docs.free();
      }
    },
    async run({ query }, select) {
      if (!isInCommandTransaction())
        throw new Error("A turn inverse runs inside a command transaction");
      const ids = await selectedDocuments(query);
      const contentKeys = await documentWriteKeys(db(), ids);
      requireWriteKeys(contentKeys);
      const admitting = await select(await capture(query, ids, null));
      await testHook("inverse.afterCaptureRead");
      if (!admitting.steps.length) return { value: admitting.value, committed: null };
      await testHook("inverse.beforeCommitScope");
      const { grants, admitted } = await admitInverse(admitting.steps, query);
      const held: RoomDocs[] = [];
      const deliveries: (() => Promise<void>)[] = [];
      let result: { value: (typeof admitting)["value"]; committed: InverseCommitted } | undefined;
      const operation = async () => {
        const selection = await select(await capture(query, ids, held));
        for (const { step } of selection.steps)
          for (const part of step.parts)
            if (admitted && !admitted.has(contentKey(part.documentId, part.room)))
              throw new Error("An inverse selected an edit without a grant");
        const committed: InverseCommitted = {
          handles: [],
          updates: [],
          inManuscript: false,
        };
        const wrote = new Set<DocumentId>();
        for (const { document, step } of selection.steps) {
          const done = await commitStep(document, step, query);
          if (done.handle) committed.handles.push(done.handle);
          committed.updates.push(...done.updates);
          committed.inManuscript ||= done.inManuscript;
          wrote.add(document.documentId);
        }
        for (const documentId of wrote) deliveries.push(() => input.refreshDocument(documentId));
        result = { value: selection.value, committed };
      };
      const projects = [query.projectId];
      let outcome: Awaited<ReturnType<typeof runEditAdmission>>;
      try {
        outcome = await runEditAdmission({
          fileAccess: input.fileAccess,
          grants,
          workProjection: input.workProjection,
          works: { projects },
          commitScope: (operation) => runInDrizzleSavepoint(input.db, operation),
          operation,
        });
      } finally {
        for (const docs of held) docs.free();
      }
      if (!outcome.ok) throw outcome.refusal;
      if (!result) throw new Error("An admitted inverse ran no operation");
      // Delivery reads the documents' rooms: only once the inverse committed.
      await afterCommit(deliveries);
      return result;
    },
    readHistory: (documentId, threadId) => history([documentId], threadId),
  };

  async function admitInverse(
    sequence: readonly { step: InverseStep }[],
    query: TurnInverseQuery,
  ): Promise<{ grants: FileGrant<"edit">[] | null; admitted: Set<string> | null }> {
    const principal = query.principal;
    if (!principal) return { grants: null, admitted: null };
    const requirements = new Map<string, { documentId: DocumentId; draftId: DraftId | null }>();
    for (const { step } of sequence)
      for (const { documentId, room } of step.parts) {
        const draftId = room.kind === "fork" ? room.draftId : null;
        requirements.set(`${contentKey(documentId, room)}:content`, {
          documentId,
          draftId,
        });
      }
    const admittedRequirements = [...requirements.values()];
    const draftIds = [
      ...new Set(admittedRequirements.flatMap((r) => (r.draftId ? [r.draftId] : []))),
    ];
    const owner = draftOwnerSql();
    const holders = draftIds.length
      ? await db()
          .select({ draftId: drafts.id, handle: owner.handle })
          .from(drafts)
          .where(inArray(drafts.id, draftIds))
      : [];
    const byDraft = new Map(holders.map((holder) => [holder.draftId, holder]));
    const grants: FileGrant<"edit">[] = [];
    for (const requirement of admittedRequirements) {
      const holder = requirement.draftId ? byDraft.get(requirement.draftId) : undefined;
      const grant = await input.fileAccess.authorizeAt(
        principal,
        requirement.draftId
          ? { kind: "draft", documentId: requirement.documentId, draftId: requirement.draftId }
          : { kind: "document", documentId: requirement.documentId },
        requirement.draftId
          ? { kind: "draft", draftId: requirement.draftId, ownerHandle: holder?.handle ?? null }
          : { kind: "live" },
        "edit",
      );
      if (isFileAccessDenied(grant)) throw new FileEditRefusedError([grant]);
      grants.push(grant);
    }
    return {
      grants,
      admitted: new Set(
        sequence.flatMap(({ step }) =>
          step.parts.map((part) => contentKey(part.documentId, part.room)),
        ),
      ),
    };
  }

  async function commitStep(
    document: InverseDocument,
    step: InverseStep,
    query: TurnInverseQuery,
  ): Promise<{ handle: string; updates: Uint8Array[]; inManuscript: boolean }> {
    const { documentId } = document;
    const receipts: ReceiptWrite["receipts"] = [];
    const updates: Uint8Array[] = [];
    let inManuscript = false;
    for (const taken of step.rooms) {
      await input.rooms.commit(db(), taken.room, taken.batch, "server:inverse");
      if (
        loroRoomName(taken.room) === loroRoomName(document.room) ||
        (taken.room.kind === "live" && document.room.kind === "fork")
      )
        updates.push(taken.batch);
      inManuscript ||= taken.inManuscript;
      receipts.push({
        origin: (taken.parts[0] as UndoablePart).origin,
        targets: taken.parts.map((part) => ({ editId: part.editId, ordinal: part.ordinal })),
        ...(taken.model ? { delta: taken.model.delta, write: { edit: taken.model.edit } } : {}),
      });
    }
    const wId = await input.ordinals.reserveWriteOrdinal(documentId, query.threadId);
    await recordDocumentEdit(db(), {
      documentId,
      actor: "agent",
      threadId: query.threadId,
      turnId: query.turnId,
      responseId: query.responseIdentity?.modelResponseId,
      toolCallId: query.toolCallId,
      wId,
      kind: step.actionKind,
      actionId: step.actionId,
      receipts,
    });
    return { handle: editHandle(wId), updates, inManuscript };
  }

  const service = createTurnInverseService(store);
  const treeHistory = createDrizzleTreeHistory(input.db, input.ordinals, (threadId, documentId) =>
    service.modelStack(documentId as DocumentId, threadId),
  );
  return { ...service, treeHistory, getDocumentAndTreeChip: createReplyReceiptChip(input) };
}

const liveRoomOf = (documentId: DocumentId): DocumentRoom => ({ kind: "live", documentId });

const contentKey = (documentId: DocumentId, room: DocumentRoom) =>
  `${documentId}:${room.kind === "fork" ? room.draftId : "live"}`;
