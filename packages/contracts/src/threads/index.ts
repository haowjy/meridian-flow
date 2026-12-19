import type { JsonValue, ProviderErrorResponse } from "@meridian-flow/runtime/gateway/shapes";
import type { McpBakedConnection, McpConnectionGrant } from "../mcp/index.js";
import type { PromptBakeId, ThreadId } from "../runtime/ids.js";

import type { ControlBody } from "./control-body.js";
import type { HandBackResult, RunState } from "./run-state.js";
import type { Thread } from "./thread.js";
import type { Block, ModelResponse, Turn } from "./turn.js";
import type { ThreadWorkBinding } from "./work-binding.js";

export type {
  ArtifactId,
  BlockId,
  ProjectId,
  PromptBakeId,
  ThreadId,
  TurnId,
  UserId,
  WorkId,
} from "../runtime/ids.js";
export { type ThreadUsage, threadUsageSchema } from "./turn.js";
export { type ThreadWorkBinding, threadWorkBindingSchema } from "./work-binding.js";

export type { JsonValue };

export type JsonObject = { [key: string]: JsonValue };

/**
 * A call the loop held back without running and without an error: `notes_step` in transcripts
 * from before the compaction wrap-up, `write_target_changed` after an earlier call in the batch
 * moved this reply's write target.
 */
export type HeldCallReason = "notes_step" | "write_target_changed";

export function heldCallReason(result: unknown): HeldCallReason | null {
  if (result === null || typeof result !== "object" || Array.isArray(result)) return null;
  const refusal = (result as { refusal?: unknown }).refusal;
  return refusal === "notes_step" || refusal === "write_target_changed" ? refusal : null;
}

export type ThreadPhase = "generating" | "waiting" | "compacting";

export type ThreadStatus =
  | { kind: "asleep" }
  | { kind: "awake"; phase: ThreadPhase; cancelRequested: boolean };

export type ThreadLeaseState = {
  status: ThreadStatus;
  runningTurnId: string | null;
  currentTool: CurrentToolCall | null;
};
export type CurrentToolCall = {
  toolCallId: string;
  toolName: string;
  input: JsonValue;
};
export type TurnRole = Turn["role"];

export const PENDING_PLACEHOLDER_ROLES = ["compaction"] as const satisfies readonly TurnRole[];
export type PendingPlaceholderRole = (typeof PENDING_PLACEHOLDER_ROLES)[number];

export function isPlaceholderRole(role: TurnRole): role is PendingPlaceholderRole {
  return PENDING_PLACEHOLDER_ROLES.some((placeholderRole) => placeholderRole === role);
}

export function isPendingPlaceholder<T extends Pick<Turn, "role" | "status">>(
  turn: T,
): turn is T & { role: PendingPlaceholderRole; status: "pending" } {
  return turn.status === "pending" && isPlaceholderRole(turn.role);
}

export type TurnOrigin = Turn["origin"];
export type BlockType = Block["blockType"];
export type BlockStatus = NonNullable<Block["status"]>;
export type ExecutionSide = NonNullable<Block["executionSide"]>;
export type FinishReason = NonNullable<Turn["finishReason"]>;
export type ThreadKind = Thread["kind"];
export type ThreadOriginType = NonNullable<Thread["originType"]>;
export type SpawnStatus = NonNullable<Thread["spawnStatus"]>;
export type PriceSource = NonNullable<ModelResponse["priceSource"]>;

export type ThreadActivityNode = {
  threadId: string;
  parentThreadId: string | null;
  ref: string | null;
  title: string | null;
  agentName: string | null;
  spawnStatus: SpawnStatus | null;
  status: ThreadStatus;
  deliveryMode: "direct" | "background_notification" | null;
  runStartedAt: string | null;
  runEndedAt: string | null;
  currentTool: CurrentToolCall | null;
  originTurnId: string | null;
};

export type ThreadActivity = {
  children: ThreadActivityNode[];
};

export type MessageIntent = "message" | "notice" | "control";

export {
  type ControlBody,
  compactControlBodySchema,
  controlBodySchema,
} from "./control-body.js";
export type EnqueueThreadControlRequest = { id: string; control: ControlBody };
export type EnqueueThreadControlResponse = {
  id: string;
  turnId: string | null;
  runState: RunState;
  handedBack?: HandBackResult["handedBack"];
};
export type WithdrawThreadControlResponse = {
  outcome: "withdrawn" | "already_started";
  runState: RunState;
};

export type MessageProvenance =
  | { kind: "writer"; actorId: string }
  | {
      kind: "agent";
      threadId: string;
      sender?: { ref: string | null; title: string | null };
      notify?: { turnId: string; toolCallId: string };
    }
  | {
      kind: "child";
      threadId: string;
      reportId: string;
      handle: string;
      outcome: string;
      agentName: string;
      callerTurnId?: string;
    }
  | { kind: "system"; source: string };

export type PendingInboxItem = {
  id: string;
  seq: number;
  intent: MessageIntent;
  control?: ControlBody;
  provenance: MessageProvenance;
  deliveryState: "awaiting_run" | "waiting";
  summary: string;
  enqueuedAt: string;
};

export type JournalEventType =
  | "work_context.changed"
  | "turn.created"
  | "turn.completed"
  | "turn.cancelled"
  | "turn.error"
  | "ask.updated"
  | "stream.delta"
  | "tool.executing"
  | "tool.output_delta"
  | "tool.connection_call"
  | "tool.result"
  | "permission.denied"
  | "usage"
  | "block.created"
  | "block.upserted"
  | "media.inclusion_decided"
  | "block.updated"
  | "block.delta"
  | "tool.invoked"
  | "tool.denied"
  | "tool.corrected"
  | "hook.verdict"
  | "agent.activated"
  | "agent.handoff"
  | "agent.fork"
  | "agent.spawn"
  | "agent.run_completed"
  | "subagent.activity"
  | "messages.handed_back"
  | "turns.forgotten"
  | "run_state.changed"
  | "thread.status"
  | "context.assembled"
  | "context.compacted"
  | "context.skill_loaded"
  | "context.source_attached"
  | "context.source_detached"
  | "model.request_sent"
  | "model.response_received"
  | "model.retried"
  | "background.started"
  | "background.rearmed"
  | "background.killed"
  | "credits.consumed"
  | "credits.exhausted"
  | "thread.created"
  | "thread.branched"
  | "notification.delivered"
  | "file.written";

export type {
  ConnectedAppMetadata,
  Thread,
  ThreadOverrides,
  ThreadVisibility,
} from "./thread.js";
export {
  CONNECTED_APP_METADATA_KEY,
  isConnectedAppChat,
  NO_OVERRIDES,
  readConnectedApp,
  threadOverridesSchema,
  threadSchema,
  threadVisibilitySchema,
} from "./thread.js";
export * from "./thread-swap.js";
export type {
  Block,
  ExternalSessionRef,
  ModelResponse,
  Turn,
  TurnDelivery,
  TurnUsage,
} from "./turn.js";
export {
  blockSchema,
  externalSessionRefSchema,
  modelResponseSchema,
  turnSchema,
  turnUsageSchema,
} from "./turn.js";

export interface PromptBakeAgent {
  slug: string;
  definitionRevisionId: string;
  name: string;
}

export interface BakedToolAccess {
  deferred: Record<string, string>;
  connectionGrant: McpConnectionGrant;
}

export interface PromptBake {
  agent?: PromptBakeAgent | null;
  id: PromptBakeId;
  ownerThreadId: ThreadId;
  workBinding?: ThreadWorkBinding | null;
  staticSystemPrompt: string;
  bakedSkillSlugs: string[];
  bakedTools: JsonValue;
  bakedToolAccess?: BakedToolAccess | null;
  bakedConnections: McpBakedConnection[];
  contentHash: string;
  createdAt: string;
}

export { formatThreadRef, normalizeThreadRef, parseThreadRef } from "../handles.js";
export { blockContentRecord } from "./block-content-record.js";
export { blockPlainText } from "./block-plain-text.js";
export type {
  ModelRequestDebugCapture,
  ModelRequestDebugMessage,
  ModelRequestDebugRecord,
  ModelRequestDebugRequest,
  ModelRequestDebugRetention,
  ModelRequestDebugSummary,
  ModelRequestDebugView,
  ModelRequestPrefix,
} from "./model-request-debug.js";
export {
  deriveModelRequestDebugViews,
  renderModelRequestDebugMarkdown,
  summarizeModelRequestDebugView,
} from "./model-request-debug.js";
export type {
  BlockUpsertedRow,
  ModelResponseReceivedRow,
  OrchestratorEvent,
} from "./orchestrator-events.js";
export type {
  PrefixCachePredictionReason,
  PrefixCachePredictionState,
} from "./prefix-cache-prediction.js";
export * from "./project-chat-feed.js";
export type { ThreadListItem, ThreadListWork } from "./projections.js";
export { replyProviderError } from "./provider-error.js";
export type {
  HandBackRequest,
  HandBackResponse,
  HandBackResult,
  RunState,
  SendNowRequest,
  SendNowResponse,
  StopRequest,
  StopResponse,
} from "./run-state.js";
export type { TurnStatus } from "./status.js";
export { isTerminalTurnStatus } from "./status.js";
export type {
  ImageDimensions,
  StoredDocumentMediaPart,
  StoredMediaPart,
  StoredTextPart,
  StoredWebMediaPart,
  ToolContentPart,
} from "./tool-result-content.js";
export { mediaRefAddress, toolContentPartText, toolContentText } from "./tool-result-content.js";
export type {
  TurnContextPreview,
  TurnContextPreviewFunctionTool,
} from "./turn-context-preview.js";
export * from "./turn-readers.js";
export type { ProviderErrorResponse };

export type ThreadAvailabilityCode = "thread_not_found" | "thread_deleted";

export interface ThreadAvailabilityDetails {
  authenticatedUserId: string;
  projectDeleted?: true;
}

export * from "./asks.js";
export {
  type BashFileChange,
  type BashResult,
  type BashTaskMeta,
  type BashTaskStatus,
  type BashTaskToolResult,
  isBashResult,
  isBashTaskToolResult,
} from "./bash-result.js";
export * from "./chat-state.js";
export type {
  WebFetchResult,
  WebPageSource,
  WebSearchHit,
  WebSearchResult,
} from "./web-results.js";
