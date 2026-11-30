import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { StoredDelta } from "@meridian/agent-edit/integration";
import { editHandle } from "@meridian/agent-edit/integration";
import type {
  CommandId,
  DocumentId,
  DraftId,
  EditOrigin,
  LinkView,
  ThreadId,
  TurnId,
  UserId,
} from "@meridian/contracts";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type {
  DocumentRemovalRecord,
  DocumentReversalResult,
  DocumentRoom,
  ReversalOutcome,
  TurnDraftState,
  TurnReceiptChip,
} from "@meridian/contracts/protocol";
import type { RoomDocs, StoredEdit } from "@meridian/document-model";
import type { OwnerLocks } from "../../../shared/draft-owner.js";
import type { Learned } from "../../../shared/tree-owners.js";
import type { Principal } from "../../file-policy/index.js";
import type { InverseStep } from "./inverse-stream.js";
import { createModelInversePolicy } from "./model-inverse-policy.js";
import { createReversalPlanner } from "./model-reversal-planner.js";

type EditKind = "write" | "undo" | "revert";
export type EditTarget = { editId: string; ordinal: number };

export type StoredInversePart = {
  id: number;
  editId: string;
  ordinal: number;
  kind: EditKind;
  actionId?: string | null;
  targets: EditTarget[];
  documentId: DocumentId;
  threadId: ThreadId | null;
  turnId: TurnId | null;
  responseId: string | null;
  toolCallId: string | null;
  actor: "agent" | "human" | "system";
  wId: number | null;
  origin: EditOrigin;
  room: DocumentRoom;
  delta: StoredDelta | null;
  edit: StoredEdit | null;
};
export type TurnInverseReadQuery = {
  threadId: ThreadId;
  turnId?: TurnId;
  responseIdentity?: import("@meridian/contracts").ResponseAuthorship;
  toolCallId?: string;
  model?: boolean;
  documentIds?: DocumentId[];
  path?: string;
  principal?: Principal;
  view?: LinkView;
  learned?: Learned;
};
export type TurnInverseQuery = TurnInverseReadQuery & {
  projectId: string;
  /**
   * Documents the caller writes after the inverse, in the same transaction: a commit takes their
   * keys with its own, in one ID order after the list keys.
   */
  alsoLock?: readonly DocumentId[];
  declared?: OwnerLocks;
};
export type CapturedRoom = {
  room: DocumentRoom;
  docs?: RoomDocs;
  closed: ClosedOwnerWhy | null;
};
export type InverseDocument = {
  documentId: DocumentId;
  uri: string;
  room: DocumentRoom;
  rooms: ReadonlyMap<string, CapturedRoom>;
  removal: DocumentRemovalRecord | null;
  createdInTurn: boolean;
  history: StoredInversePart[];
  copies: boolean;
};
export type PreparedDocumentInverse = {
  document: InverseDocument;
  steps: InverseStep[];
  compacted: number;
};
export type InverseSelection<T> = {
  steps: { document: InverseDocument; step: InverseStep }[];
  value: T;
};
export type InverseCommitted = {
  handles: string[];
  updates: Uint8Array[];
  treeReversed: number;
  inManuscript: boolean;
};
export interface TurnInverseStore {
  read<T>(
    query: TurnInverseReadQuery,
    use: (documents: InverseDocument[]) => Promise<T>,
  ): Promise<T>;
  run<T>(
    input: { query: TurnInverseQuery; kind: "undo" | "revert"; userId?: UserId },
    select: (documents: InverseDocument[]) => Promise<InverseSelection<T>>,
  ): Promise<{ value: T; committed: InverseCommitted | null }>;
  ownersOf(query: TurnInverseQuery, userId: UserId | undefined): Promise<OwnerLocks>;
  treeSteps(query: TurnInverseReadQuery): Promise<{ acting: number; taken: number }>;
  restoreStates(
    query: TurnInverseReadQuery,
  ): Promise<{ offered: DraftId[]; restored: { draft: DraftId; press: CommandId }[] }>;
  treeDraftStates(
    query: TurnInverseReadQuery,
    restored: readonly { draft: DraftId; press: CommandId }[],
  ): Promise<Record<string, TurnDraftState>>;
  readHistory(documentId: DocumentId, threadId: string): Promise<StoredInversePart[]>;
}
type TurnRow = Pick<StoredInversePart, "kind" | "threadId" | "turnId" | "origin">;
const targetsTurn = (part: TurnRow, query: TurnInverseReadQuery) =>
  (part.kind === "write" || part.kind === "revert") &&
  part.threadId === query.threadId &&
  part.turnId === query.turnId &&
  !part.origin.draftId;

async function prepare(
  documents: InverseDocument[],
  query: TurnInverseReadQuery,
  actionId: string,
): Promise<{ plans: PreparedDocumentInverse[]; undoneByWriter: boolean }> {
  let undoneByWriter = false;
  const planOf = async (document: InverseDocument): Promise<PreparedDocumentInverse> => {
    await setImmediate();
    const entryPlanner = createReversalPlanner(document, query);
    {
      const targets = document.history.filter((part) => {
        if (!targetsTurn(part, query)) return false;
        const takenBy = entryPlanner.takenBy(part);
        if (takenBy) {
          undoneByWriter ||= takenBy.some((action) =>
            action.parts.every((undo) => undo.actor === "human"),
          );
          return false;
        }
        return !document.createdInTurn;
      });
      const byEdit = new Map<string, StoredInversePart[]>();
      for (const part of targets)
        byEdit.set(part.editId, [...(byEdit.get(part.editId) ?? []), part]);
      const originals = [...byEdit.values()]
        .map((parts) => ({
          at: Math.max(...parts.map((part) => part.id)),
          parts: parts.sort((a, b) => b.id - a.id),
        }))
        .sort((a, b) => b.at - a.at);
      const steps: InverseStep[] = [];
      let compacted = 0;
      for (const { at, parts } of originals) {
        const entry = {
          id: parts[0]?.editId ?? "",
          handle: parts[0]?.wId === null ? "" : editHandle(parts[0]?.wId ?? 0),
          parts,
        };
        const planned = entryPlanner.turnTextPlan(entry, query);
        if (!planned) continue;
        const took = entryPlanner.takeOut(planned.selection);
        compacted += took.compacted;
        if (took.taken.length)
          steps.push({
            parts: took.taken,
            rooms: took.rooms,
            actionId,
            actionKind: planned.actionKind,
            at,
          });
      }
      return { document, steps, compacted };
    }
  };
  const plans: PreparedDocumentInverse[] = [];
  for (const document of documents) plans.push(await planOf(document));
  return { plans, undoneByWriter };
}

function inSequence(plans: readonly PreparedDocumentInverse[]) {
  return plans
    .flatMap(({ document, steps }) => steps.map((step) => ({ document, step })))
    .sort((a, b) => b.step.at - a.step.at);
}
const hasSteps = (plans: PreparedDocumentInverse[]) => plans.some((plan) => plan.steps.length > 0);
const partsOf = (plan: PreparedDocumentInverse) =>
  plan.steps.reduce((n, step) => n + step.parts.length, 0);

export function createTurnInverseService(store: TurnInverseStore) {
  return {
    ...createModelInversePolicy(store),
    async getDocumentAndTreeChip(
      threadId: ThreadId,
      turnId: TurnId,
    ): Promise<TurnReceiptChip | null> {
      const query = { threadId, turnId };
      return store.read(query, async (documents) => {
        const tree = await store.treeSteps(query);
        const { offered, restored } = await store.restoreStates(query);
        const treeStates = await store.treeDraftStates(query, restored);
        if (!documents.length && !tree.acting && !tree.taken && !Object.keys(treeStates).length)
          return null;
        const drafts = Object.keys(treeStates).length ? treeStates : undefined;
        const restore = {
          ...(offered.length ? { restore: offered } : {}),
          ...(restored.length ? { restored } : {}),
        };
        const { plans: undo, undoneByWriter } = await prepare(documents, query, randomUUID());
        if (hasSteps(undo) || tree.acting) return { control: "undo", drafts, ...restore };
        return {
          control: "view_change",
          drafts,
          ...restore,
          ...(tree.taken || undoneByWriter ? { undone: true as const } : {}),
        };
      });
    },
    reversalOwners(
      query: TurnInverseQuery & { actor: { type: "user"; userId: string } | { type: "agent" } },
    ): Promise<OwnerLocks> {
      return store.ownersOf(
        query,
        query.actor.type === "user" ? (query.actor.userId as UserId) : undefined,
      );
    },
    async reverseTurn(
      query: TurnInverseQuery & { actor: { type: "user"; userId: string } | { type: "agent" } },
    ): Promise<ReversalOutcome> {
      const tree = await store.treeSteps(query);
      const treeSteps = tree.acting + tree.taken;
      const actionId = randomUUID();
      const { value, committed } = await store.run(
        {
          query,
          kind: "undo",
          userId: query.actor.type === "user" ? (query.actor.userId as UserId) : undefined,
        },
        async (documents) => {
          const prepared = await prepare(documents, query, actionId);
          return { steps: inSequence(prepared.plans), value: prepared };
        },
      );
      const { plans, undoneByWriter } = value;
      if (!query.documentIds && !plans.length && !treeSteps)
        return { status: "nothing_to_undo", documents: [] };
      const accepted =
        (committed?.treeReversed ?? 0) +
        (committed ? plans.reduce((n, plan) => n + partsOf(plan), 0) : 0);
      const compacted = plans.some((plan) => plan.compacted > 0);
      return {
        status: accepted
          ? compacted
            ? "partial"
            : "reversed"
          : undoneByWriter
            ? "reversed"
            : "expired",
        documents: plans.flatMap((plan): DocumentReversalResult[] => {
          const reversed = committed ? partsOf(plan) : 0;
          const old = plan.compacted;
          if (!reversed && !old) return [];
          return [
            {
              documentId: plan.document.documentId,
              uri: plan.document.uri,
              status: old ? (reversed ? "partial" : "expired") : "reversed",
              ...(old
                ? {
                    text: `${old} of the reply's edits ${old === 1 ? "stays" : "stay"}: the document no longer keeps history that old.`,
                  }
                : {}),
            },
          ];
        }),
      };
    },
  };
}
export type TurnInverseService = ReturnType<typeof createTurnInverseService>;
