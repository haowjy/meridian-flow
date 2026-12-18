import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  Block,
  HandBackResponse,
  JsonObject,
  JsonValue,
  OrchestratorEvent,
  Thread,
  ToolContentPart,
  Turn,
} from "@meridian/contracts/threads";
import type { Notice } from "../../../notices/index.js";
import type { SpawnTranscript } from "../../spawn/spawn-transcript.js";
import type { CompactionDecision } from "../compaction/decision.js";
import type { TerminalCause } from "../execution/execution-finalizer.js";
import type { ForgettingDecision } from "../lifecycle/forget-failed-attempt.js";
import type { InboxWorkSelection } from "../lifecycle/next-inbox-work.js";
import type { TurnPayer, TurnRoute } from "../lifecycle/runner-selection.js";
import type { InboxMessage, Lease, MessageDraft } from "../ports.js";
import type { drainInbox, InboxDrain } from "../prompt/inbox-context.js";
import type { ReferenceEvidence } from "../prompt/reference-context.js";
import type { AssembledNextTurnContext } from "../prompt/turn-context-assembly.js";
import type { createRuntimeDelivery } from "./delivery-service.js";

export class HandBackConflictError extends Error {
  readonly code = "hand_back_conflict" as const;
  constructor(readonly requestId: string) {
    super(`Hand-back request ${requestId} was already used with another body`);
    this.name = "HandBackConflictError";
  }
}

export class InvalidBranchTargetError extends Error {
  readonly code = "invalid_branch_target" as const;
  constructor(readonly targetTurnId: string) {
    super(`Branch target turn is unavailable: ${targetTurnId}`);
    this.name = "InvalidBranchTargetError";
  }
}

export class LostRunError extends Error {
  constructor(readonly lease: Lease) {
    super(`Run ${lease.executionId} lost its lease`);
    this.name = "LostRunError";
  }
}

export type DeliveryTransaction = {
  enqueue(draft: MessageDraft): Promise<InboxMessage>;
  acknowledge(ids: readonly string[]): Promise<void>;
  lockOwnedLease(lease: Lease): Promise<{ cancelRequested: boolean } | null>;
  materializePrefix(): Promise<void>;
  publishRunState(): Promise<string | null>;
  departAndBranch<T>(input: {
    requestId: string;
    targetTurnId: TurnId;
    branchParentTurnId: TurnId | null;
    enter: (branchedEvent: (activeLeafTurnId: TurnId | null) => OrchestratorEvent) => Promise<T>;
  }): Promise<{
    handedBack: HandBackResponse["handedBack"];
    cancelledExecutionId: string | null;
    result: T;
  }>;
};
type DeliveryService = ReturnType<typeof createRuntimeDelivery>;

export type DeliveryProducer = Pick<DeliveryService, "enqueue" | "withThreadLock">;
export type RunLoopDelivery = Pick<
  DeliveryService,
  | "advanceBoundary"
  | "ackWithResponse"
  | "storeUnderLease"
  | "blockForUsage"
  | "readPendingProjection"
  | "close"
  | "withThreadLock"
>;
export type RunSessionDelivery = Pick<
  DeliveryService,
  "settleStaleExecution" | "releaseExecution" | "answerRunState" | "stop" | "handBack" | "sendNow"
>;
export type DeliveryRecovery = Pick<
  DeliveryService,
  "settleStaleExecution" | "retireOrphanedReply" | "clearOrphanedTurn"
>;
export type ExternalTurnDelivery = Pick<DeliveryService, "runExternalTurn" | "deliverToClient">;

export type ExternalTurnToolResult = {
  content: ToolContentPart[];
  result?: JsonValue;
  isError?: boolean;
  metadata?: JsonObject;
  blockId?: string;
};

export type RunExternalTurnInput<TResult extends ExternalTurnToolResult> = {
  threadId: ThreadId;
  toolCall: {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  };
  metadata?: JsonValue | null;
  signal?: AbortSignal;
  /** `transcript` writes blocks into the external turn between its tool_use and tool_result. */
  execute: (context: {
    thread: Thread;
    turn: Turn;
    transcript: SpawnTranscript;
  }) => Promise<TResult>;
};

export type ReservationWrite = {
  turnId: TurnId;
  turnKind: "assistant" | "compaction";
  messageIds: readonly string[];
  events: OrchestratorEvent[];
};

export type RunStartBoundary<T> = {
  lease: Lease;
  currentTurn: null;
  signal?: AbortSignal;
  retryOf?: TurnId;
  prepare(selection: DeliverySelection): Promise<
    | (ReservationWrite & {
        value: T;
        completedControlIds?: string[];
        preparationFailure?: unknown;
        expectedForgetting?: ForgettingDecision;
        setupStillCurrent?: (currentThread: Thread) => Promise<boolean>;
        persistPromptBake?: () => Promise<void>;
        claimExistingTurn?: () => Promise<void>;
        admit?: () => Promise<void>;
      })
    | { retire: readonly string[] }
    | null
  >;
};
export type DeliveryBoundary<TCurrent = undefined> = Pick<
  Parameters<typeof drainInbox>[0],
  "knownTurnIds" | "expectedLeafTurnId" | "prepareAdoptedTurn"
> & {
  lease: Lease;
  currentTurn: Turn;
  completing?: boolean;
  // The AI moved the chat's write target: complete the current turn and pin the successor to
  // the chat's live target.
  retarget?: boolean;
  preferredSuccessorTurnId?: TurnId;
  carriedReservedForUserTurnIds?: readonly string[];
  signal?: AbortSignal;
  continueTask?: boolean;
  recordEvidence?: (turnId: TurnId, evidence: ReferenceEvidence) => Promise<void>;
  admit?: (turn: Turn, adopted: readonly InboxMessage[]) => Promise<boolean>;
  prepareCurrent?: () => Promise<TCurrent>;
  current:
    | { kind: "assistant" }
    | {
        kind: "placeholder";
        complete: (
          prepared: TCurrent | undefined,
          failure: unknown | undefined,
        ) => Promise<{ turn: Turn; blocks: Block[] }>;
      };
  prepareNextContext: (
    drain: InboxDrain,
    current: TCurrent | undefined,
    selection: DeliveryBoundarySelection,
  ) => Promise<{
    events: OrchestratorEvent[];
    turns: Turn[];
    blocks: Block[];
    requiresSplit: boolean;
    compaction?: CompactionDecision;
    context?: AssembledNextTurnContext;
    payer?: TurnPayer;
    route?: TurnRoute;
    successorFailure?: unknown;
  }>;
};
export type DeliverySelectionFields = {
  batch: InboxMessage[];
  deferred: InboxMessage[];
  continueTask?: boolean;
  outstanding: InboxMessage[];
  notices: Notice[];
  activeLeafTurnId: TurnId | null;
  thread: Thread;
};
export type DeliverySelection = DeliverySelectionFields & {
  next: InboxWorkSelection;
};
export type DeliveryBoundarySelection = DeliverySelectionFields & {
  yieldReply: boolean;
};
export type AdoptedBatch<TCurrent = undefined> = {
  drain: InboxDrain;
  next: Turn;
  split: boolean;
  terminal?: boolean;
  completed?: Turn;
  completedBlocks?: Block[];
  compaction?: Extract<CompactionDecision, { kind: "compact" }>;
  preparationFailure?: unknown;
  preparedCurrent?: TCurrent;
  context?: AssembledNextTurnContext;
  payer?: TurnPayer;
  yielded?: boolean;
  executionSelector?: TurnId;
};
export type CloseBoundaryInput = {
  lease: Lease;
  turnId: TurnId;
  currentTurn?: Pick<Turn, "workId" | "draftId">;
  cause: TerminalCause;
  localCancellation?: () => TerminalCause | null;
  settleSummaryResponses?: () => Promise<void>;
  continueOnPending?: boolean;
};
