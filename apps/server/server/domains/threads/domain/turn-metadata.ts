import type { TypedFailureReason } from "@meridian/contracts/failures";
import type { McpConnectionId, McpPinId } from "@meridian/contracts/mcp";
import type { AiProviderId } from "@meridian/contracts/providers";
import { SummaryRejectionReasonCodec } from "@meridian/contracts/runtime";
import {
  isConversationTurn,
  type JsonObject,
  type JsonValue,
  type ProviderErrorResponse,
  type ThreadWorkBinding,
  type Turn,
  threadWorkBindingSchema,
} from "@meridian/contracts/threads";
import { aiWriteModeSchema } from "@meridian/contracts/works";
import { z } from "zod";

export const SystemUpdateMetadataCodec = z
  .object({
    kind: z.literal("system_update"),
    section: z.string().min(1),
  })
  .passthrough();

export const SystemNotificationMetadataCodec = z
  .object({
    kind: z.literal("system_update"),
    source: z.string().min(1),
  })
  .passthrough();

export const ToolUpdatesMetadataCodec = SystemUpdateMetadataCodec.extend({
  section: z.literal("tool_updates"),
  bakeId: z.string(),
  replyTurnId: z.string(),
  surface: z.object({
    builtins: z.record(z.string(), z.string()),
    connectionGrant: z.object({ call: z.boolean(), describe: z.boolean() }),
    connections: z.array(
      z.object({
        name: z.string(),
        connectionId: z.custom<McpConnectionId>((value) => typeof value === "string"),
        pinId: z.custom<McpPinId>((value) => typeof value === "string"),
      }),
    ),
  }),
});

export const SavedSubagentReportMetadataCodec = SystemUpdateMetadataCodec.extend({
  section: z.literal("saved_subagent_report"),
});

export const MediaContextBreakCodec = z.object({
  blockId: z.string(),
  uri: z.string(),
  mediaType: z.string(),
  reason: z.enum(["asset_unavailable", "asset_unavailable_first_sight", "budget_eviction"]),
});

export const MediaInclusionMetadataCodec = SystemUpdateMetadataCodec.extend({
  section: z.literal("media_inclusion"),
  breaks: z.array(MediaContextBreakCodec),
});

export const InboxMessageMetadataCodec = z
  .object({
    kind: z.literal("inbox_message"),
    agentRequestKind: z.enum(["child_seed", "foreground_message"]).optional(),
    sender: z
      .object({
        threadId: z.string(),
        ref: z.string().nullable(),
        title: z.string().nullable(),
      })
      .optional(),
  })
  .passthrough();

export const ChildCompletionMetadataTagCodec = z
  .object({ kind: z.literal("subagent_update") })
  .passthrough();

export const ChildCompletionMetadataCodec = z.object({
  kind: z.literal("subagent_update"),
  handle: z.string(),
  outcome: z.enum(["succeeded", "failed", "cancelled"]),
  execution: z.string().nullable(),
  childThreadId: z.string(),
  agentName: z.string(),
});

export const DerivationSeedMetadataCodec = z.object({
  kind: z.literal("derivation_seed"),
  derivation: z.enum(["fork", "handoff"]),
});

const modelElisionsCodec = z.array(
  z.object({
    blockId: z.string(),
    treatment: z.enum(["stale_read", "stale_write", "reshown"]),
    uris: z.array(z.string()),
    content: z.json(),
  }),
);

const compactedThroughCodec = z.object({
  turnId: z.string().min(1),
  blockSequence: z.number().int().nonnegative().optional(),
});

export const CompactionFailureReasonCodec = z.enum([
  "context_too_large",
  "compaction_failed",
  "context_window_exceeded",
  ...SummaryRejectionReasonCodec.options,
  "interrupted",
]);
export const CompactionFailurePhaseCodec = z.enum([
  "summary",
  "initial_prepare",
  "delivery",
  "recovery",
]);
export const CompactionFailureOutcomeCodec = z.object({
  reason: CompactionFailureReasonCodec,
  phase: CompactionFailurePhaseCodec,
  estimatedTokens: z.number().int().nonnegative().optional(),
  fitLimitTokens: z.number().int().nonnegative().optional(),
});

export type CompactionFailureOutcome = z.infer<typeof CompactionFailureOutcomeCodec>;

type AssertClassified<_Reason extends TypedFailureReason> = true;
type _FailureReasonsAreClassified = [
  AssertClassified<z.infer<typeof CompactionFailureReasonCodec>>,
];

const compactionFailureMetadataFields = {
  reason: CompactionFailureReasonCodec.optional(),
  phase: CompactionFailurePhaseCodec.optional(),
  estimatedTokens: z.number().int().nonnegative().optional(),
  fitLimitTokens: z.number().int().nonnegative().optional(),
};

const compactionMetadataFields = {
  elisions: modelElisionsCodec.optional(),
  historyReadable: z.boolean().optional(),
  trigger: z.enum(["auto", "manual"]).optional(),
  controlMessageId: z.string().min(1).optional(),
  instructions: z.string().min(1).optional(),
};

export const CompactionPlanMetadataCodec = z
  .object({
    ...compactionMetadataFields,
    compactedThrough: compactedThroughCodec,
    pinnedRequestTurnIds: z.array(z.string().min(1)),
    ...compactionFailureMetadataFields,
  })
  .passthrough()
  .superRefine((metadata, context) => {
    if ((metadata.reason === undefined) !== (metadata.phase === undefined)) {
      context.addIssue({
        code: "custom",
        message: "Compaction failure metadata must include both reason and phase",
      });
    }
  });

const CompactionFailureMetadataCodec = z
  .object({
    ...compactionMetadataFields,
    compactedThrough: compactedThroughCodec.optional(),
    pinnedRequestTurnIds: z.array(z.string().min(1)).optional(),
    reason: CompactionFailureReasonCodec,
    phase: CompactionFailurePhaseCodec,
    estimatedTokens: z.number().int().nonnegative().optional(),
    fitLimitTokens: z.number().int().nonnegative().optional(),
  })
  .passthrough();

export const CompactionMetadataCodec = z.union([
  CompactionPlanMetadataCodec,
  CompactionFailureMetadataCodec,
]);

const PromptEpochCause = z.enum(["compaction", "swap"]);

export const PromptEpochMetadataCodec = z.union([
  z
    .object({
      kind: z.literal("prompt_epoch_boundary"),
      cause: PromptEpochCause,
    })
    .passthrough(),
  z.object({ promptEpoch: z.object({ cause: PromptEpochCause }) }).passthrough(),
]);

export const SteerMetadataCodec = z.object({ delivery: z.literal("steer") }).passthrough();

export const WriteModeSwitchMetadataCodec = z.object({
  kind: z.literal("write_mode_switch"),
  mode: aiWriteModeSchema,
  controlMessageId: z.string().min(1).optional(),
});
export type WriteModeSwitchMetadata = z.infer<typeof WriteModeSwitchMetadataCodec>;

export type MediaContextBreak = z.infer<typeof MediaContextBreakCodec>;
export type MediaInclusionMetadata = z.infer<typeof MediaInclusionMetadataCodec>;
export type CompactionMetadata = z.infer<typeof CompactionMetadataCodec>;
export type CompactionPlanMetadata = z.infer<typeof CompactionPlanMetadataCodec>;
export type CompactionFailureReason = z.infer<typeof CompactionFailureReasonCodec>;
export type CompactionFailurePhase = z.infer<typeof CompactionFailurePhaseCodec>;
export type AgentRequestOrigin = "spawn" | "message";
export type AgentRequestSource = "inbox_message" | "child_seed" | "foreground_message";

export type HistoryItemClass =
  | { kind: "writer_request"; delivery?: "steer" }
  | { kind: "agent_request"; source: AgentRequestSource }
  | { kind: "child_completion" }
  | { kind: "system_notification"; source: string }
  | { kind: "work_update" }
  | { kind: "notice" }
  | { kind: "skill_body" }
  | { kind: "compaction_notes" }
  | { kind: "media_update" }
  | { kind: "fork_or_handoff_seed"; derivation: "fork" | "handoff" }
  | { kind: "compaction"; metadata?: CompactionMetadata }
  | { kind: "system_update" }
  | { kind: "assistant_response" }
  | { kind: "other" };

export function systemNotificationMetadata(source: string): JsonObject {
  return { kind: "system_update", source };
}

export function writerSendMetadata(
  metadata: JsonValue | null | undefined,
  delivery: "send" | "steer" = "send",
): JsonValue | null {
  if (delivery === "steer") return steerMetadata(metadata);
  return metadata ?? null;
}

export function steerMetadata(metadata: JsonValue | null | undefined): JsonObject {
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    return { ...(metadata as JsonObject), delivery: "steer" };
  }
  return metadata === null || metadata === undefined
    ? { delivery: "steer" }
    : { delivery: "steer", originalMetadata: metadata };
}

export function inboxMessageMetadata(extra: JsonObject = {}): JsonObject {
  return { ...extra, kind: "inbox_message" };
}

type AgentRequestSender = { threadId: string; ref: string | null; title: string | null };

export function agentRequestMetadata(
  origin: AgentRequestOrigin,
  sender: AgentRequestSender,
): JsonObject {
  return origin === "spawn" ? childSeedMetadata(sender) : foregroundMessageMetadata(sender);
}

export function childSeedMetadata(sender?: AgentRequestSender): JsonObject {
  return { kind: "inbox_message", agentRequestKind: "child_seed", ...(sender ? { sender } : {}) };
}

export function foregroundMessageMetadata(sender: AgentRequestSender): JsonObject {
  return { kind: "inbox_message", agentRequestKind: "foreground_message", sender };
}

export function childCompletionMetadata(input: {
  handle: string;
  outcome: string;
  execution: string | null;
  childThreadId: string;
  agentName: string;
}): JsonObject {
  return { kind: "subagent_update", ...input };
}

export const WorkUpdateMetadataCodec = SystemUpdateMetadataCodec.extend({
  section: z.literal("work_context"),
  binding: threadWorkBindingSchema,
});

export function workUpdateMetadata(binding: ThreadWorkBinding): JsonObject {
  return {
    ...systemUpdateMetadata("work_context"),
    binding,
  };
}

export function writeModeSwitchMetadata(input: Omit<WriteModeSwitchMetadata, "kind">): JsonObject {
  return {
    kind: "write_mode_switch",
    mode: input.mode,
    ...(input.controlMessageId ? { controlMessageId: input.controlMessageId } : {}),
  };
}

export function isWriteModeSwitchTurn(turn: Pick<Turn, "role" | "metadata">): boolean {
  return turn.role === "system" && WriteModeSwitchMetadataCodec.safeParse(turn.metadata).success;
}

export function noticesMetadata(): JsonObject {
  return systemUpdateMetadata("notices");
}

export function skillBodyMetadata(): JsonObject {
  return systemUpdateMetadata("skill_body");
}

export { isCompactionNotesTurn } from "@meridian/contracts/threads";

export function compactionNotesMetadata(): JsonObject {
  return systemUpdateMetadata("compaction_notes");
}

export function compactionSummaryMetadata(): JsonObject {
  return systemUpdateMetadata("compaction_summary");
}

export function isCompactionSummaryTurn(turn: Pick<Turn, "metadata">): boolean {
  const parsed = SystemUpdateMetadataCodec.safeParse(turn.metadata);
  return parsed.success && parsed.data.section === "compaction_summary";
}

export function savedSubagentReportMetadata(): JsonObject {
  return systemUpdateMetadata("saved_subagent_report");
}

export type SystemUpdateSection =
  | "work_context"
  | "notices"
  | "skill_body"
  | "compaction_notes"
  | "compaction_summary"
  | "saved_subagent_report"
  | "media_inclusion";

function systemUpdateMetadata(section: SystemUpdateSection): JsonObject {
  return { kind: "system_update", section };
}

export function derivationSeedMetadata(derivation: "fork" | "handoff"): JsonObject {
  return { kind: "derivation_seed", derivation };
}

export function handoffSeedMetadata(input: {
  sourceThreadId: string;
  sourceRef: string;
  sourceTitle: string | null;
  cutoffTurnId: string;
}): JsonObject {
  return { ...derivationSeedMetadata("handoff"), ...input };
}

export function compactionTurnMetadata(metadata: CompactionPlanMetadata): JsonObject {
  return {
    compactedThrough: { ...metadata.compactedThrough },
    pinnedRequestTurnIds: metadata.pinnedRequestTurnIds,
    ...(metadata.trigger ? { trigger: metadata.trigger } : {}),
    ...(metadata.instructions ? { instructions: metadata.instructions } : {}),
  };
}

const REPLY_PROVIDER_MESSAGE_LIMIT = 1_000;

export function replyFailureMetadata(
  metadata: JsonValue | null | undefined,
  failure: {
    reason: string;
    retryable?: boolean;
    providerError?: ProviderErrorResponse;
    byoProvider?: AiProviderId;
  },
): JsonObject {
  const previous =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as JsonObject)
      : {};
  const preserved = { ...previous };
  delete preserved.retryable;
  delete preserved.providerError;
  delete preserved.byoProvider;
  const { providerError, byoProvider } = failure;
  return {
    ...preserved,
    reason: failure.reason,
    ...(failure.retryable === undefined ? {} : { retryable: failure.retryable }),
    ...(byoProvider ? { byoProvider } : {}),
    ...(providerError
      ? {
          providerError: {
            status: providerError.status,
            message: providerError.message.slice(0, REPLY_PROVIDER_MESSAGE_LIMIT),
          },
        }
      : {}),
  };
}

export function compactionFailureMetadata(
  metadata: JsonValue | null | undefined,
  failure: CompactionFailureOutcome,
): JsonObject {
  const previous =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as JsonObject)
      : {};
  const preserved = { ...previous };
  delete preserved.reason;
  delete preserved.phase;
  delete preserved.estimatedTokens;
  delete preserved.fitLimitTokens;
  return {
    ...preserved,
    reason: failure.reason,
    phase: failure.phase,
    ...(failure.estimatedTokens === undefined ? {} : { estimatedTokens: failure.estimatedTokens }),
    ...(failure.fitLimitTokens === undefined ? {} : { fitLimitTokens: failure.fitLimitTokens }),
  };
}

export function encodeMediaInclusionMetadata(breaks: readonly MediaContextBreak[]): JsonObject {
  return {
    kind: "system_update",
    section: "media_inclusion",
    breaks: breaks.map(({ blockId, uri, mediaType, reason }) => ({
      blockId,
      uri,
      mediaType,
      reason,
    })),
  };
}

export function decodeMediaInclusionMetadata(value: unknown): MediaInclusionMetadata | null {
  const parsed = MediaInclusionMetadataCodec.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function promptEpochMetadata(
  metadata: JsonValue | null | undefined,
  cause: z.infer<typeof PromptEpochCause> = "compaction",
): JsonObject {
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    return { ...(metadata as JsonObject), promptEpoch: { cause } };
  }
  return {
    kind: "prompt_epoch_boundary",
    cause,
    previousMetadata: metadata ?? null,
  };
}

export function isSystemUpdateMetadata(metadata: Turn["metadata"]): boolean {
  return SystemUpdateMetadataCodec.safeParse(metadata).success;
}

export function isPromptEpochMetadata(metadata: Turn["metadata"]): boolean {
  return PromptEpochMetadataCodec.safeParse(metadata).success;
}

export function classifyHistoryItem(
  turn: Pick<Turn, "role" | "origin" | "metadata">,
): HistoryItemClass {
  if (turn.role === "compaction") {
    const compaction = CompactionMetadataCodec.safeParse(turn.metadata);
    return compaction.success
      ? { kind: "compaction", metadata: compaction.data }
      : { kind: "compaction" };
  }

  const derivationSeed = DerivationSeedMetadataCodec.safeParse(turn.metadata);
  if (derivationSeed.success) {
    return { kind: "fork_or_handoff_seed", derivation: derivationSeed.data.derivation };
  }

  if (MediaInclusionMetadataCodec.safeParse(turn.metadata).success) {
    return { kind: "media_update" };
  }

  if (SavedSubagentReportMetadataCodec.safeParse(turn.metadata).success) {
    return { kind: "system_update" };
  }

  const systemUpdate = SystemUpdateMetadataCodec.safeParse(turn.metadata);
  if (systemUpdate.success) {
    if (systemUpdate.data.section === "work_context") return { kind: "work_update" };
    if (systemUpdate.data.section === "notices") return { kind: "notice" };
    if (systemUpdate.data.section === "compaction_notes") return { kind: "compaction_notes" };
    if (systemUpdate.data.section === "skill_body") return { kind: "skill_body" };
    return { kind: "system_update" };
  }

  if (turn.role === "system") {
    const notification = SystemNotificationMetadataCodec.safeParse(turn.metadata);
    if (notification.success) {
      return { kind: "system_notification", source: notification.data.source };
    }
    if (ChildCompletionMetadataCodec.safeParse(turn.metadata).success) {
      return { kind: "child_completion" };
    }
  }

  if (turn.role === "user") {
    if (turn.origin === "writer") {
      return SteerMetadataCodec.safeParse(turn.metadata).success
        ? { kind: "writer_request", delivery: "steer" }
        : { kind: "writer_request" };
    }
    const inbox = InboxMessageMetadataCodec.safeParse(turn.metadata);
    if (turn.origin === "system" && inbox.success) {
      return { kind: "agent_request", source: inbox.data.agentRequestKind ?? "inbox_message" };
    }
  }

  if (turn.role === "assistant" && turn.origin === "assistant") {
    return { kind: "assistant_response" };
  }
  return { kind: "other" };
}

export function isHistoryEntryTurn(
  turn: Pick<Turn, "role" | "origin" | "status" | "metadata">,
): boolean {
  if (turn.role === "compaction") return turn.status === "complete";
  if (isConversationTurn(turn)) return true;
  const kind = classifyHistoryItem(turn).kind;
  return kind === "child_completion" || kind === "system_notification";
}

export function isInformationalSystemTurn(
  turn: Pick<Turn, "role" | "origin" | "status" | "metadata">,
): boolean {
  if (turn.role !== "system" || isHistoryEntryTurn(turn)) return false;
  return classifyHistoryItem(turn).kind !== "fork_or_handoff_seed";
}

export function activeCompaction(turns: readonly Turn[]): Turn | null {
  return (
    [...turns]
      .sort((a, b) => b.position - a.position)
      .find((turn) => turn.role === "compaction" && turn.status === "complete") ?? null
  );
}
