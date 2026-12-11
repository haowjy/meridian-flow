import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  AskContinuationState,
  AskResolution,
  AskStatus,
  AskToolCall,
  QuestionAskPayload,
} from "@meridian/contracts/threads";

export type StoredAsk = {
  id: string;
  threadId: ThreadId;
  askingTurnId: TurnId;
  executionId: string;
  toolCalls: AskToolCall[];
  payload: QuestionAskPayload;
  status: AskStatus;
  resolution: AskResolution | null;
  submissionId: string | null;
  continuation: AskContinuationState | null;
  continuationTurnId: TurnId | null;
  createdAt: Date;
  resolvedAt: Date | null;
};

export type ClaimedAsk = { ask: StoredAsk; wasLive: boolean };

export type CreateAskInput = Omit<
  StoredAsk,
  "id" | "createdAt" | "resolvedAt" | "continuation" | "continuationTurnId"
> & { id?: string; resolvedAt?: Date | null };

export interface AskRepository {
  create(input: CreateAskInput): Promise<StoredAsk>;
  findById(id: string): Promise<StoredAsk | null>;
  findLiveByTurnForUpdate(turnId: TurnId): Promise<StoredAsk | null>;
  findOpenByThread(threadId: ThreadId): Promise<StoredAsk | null>;
  findLiveByThread(threadId: ThreadId): Promise<StoredAsk | null>;
  claimLineage(input: {
    threadIds: readonly ThreadId[];
    owner: { threadId: ThreadId; turnId: TurnId | null; execution: string | null } | null;
  }): Promise<ClaimedAsk[]>;
  cancelLiveAndOwedForThread(threadId: ThreadId): Promise<ClaimedAsk[]>;
  admitContinuation(input: { id: string; turnId: TurnId }): Promise<StoredAsk | null>;
  listByThread(threadId: ThreadId): Promise<StoredAsk[]>;
  listByTurnIds(turnIds: readonly TurnId[]): Promise<StoredAsk[]>;
  extendPending(input: {
    id: string;
    toolCall: AskToolCall;
    questions: QuestionAskPayload["questions"];
  }): Promise<StoredAsk | null>;
  openPending(id: string, turnId: TurnId): Promise<StoredAsk | null>;
  cancelPendingByTurn(turnId: TurnId): Promise<StoredAsk[]>;
  resolveOpen(input: {
    id: string;
    status: Extract<AskStatus, "answered" | "cancelled">;
    resolution: AskResolution;
    submissionId?: string | null;
    resolvedAt: Date;
  }): Promise<StoredAsk | null>;
  resolveLive(input: {
    id: string;
    status: Extract<AskStatus, "answered" | "cancelled">;
    resolution: AskResolution;
    resolvedAt: Date;
  }): Promise<StoredAsk | null>;
}
