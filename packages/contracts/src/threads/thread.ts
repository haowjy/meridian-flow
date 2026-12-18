import { z } from "zod";
import { reasoningLevelSchema } from "../agents/execution-knobs.js";

export const threadOverridesSchema = z.strictObject({
  model: z.string().min(1).nullable(),
  effort: reasoningLevelSchema.nullable(),
});
export type ThreadOverrides = z.infer<typeof threadOverridesSchema>;
export const NO_OVERRIDES: ThreadOverrides = { model: null, effort: null };

export const threadVisibilitySchema = z.enum(["private", "space"]);
export type ThreadVisibility = z.infer<typeof threadVisibilitySchema>;

export const threadSchema = z.object({
  id: z.string().min(1),
  visibility: threadVisibilitySchema.optional(),
  projectId: z.string().min(1),
  workId: z.string().nullable(),
  userId: z.string().min(1),
  kind: z.enum(["primary", "subagent"]),
  title: z.string().nullable(),
  ref: z.string().nullable(),
  initialPromptBakeId: z.string().nullable(),
  agentDefinitionRevisionId: z.string().nullable(),
  agentName: z.string().nullable(),
  overrides: threadOverridesSchema,
  nextSeq: z
    .string()
    .regex(/^(0|[1-9]\d*)$/)
    .optional(),
  activeLeafTurnId: z.string().nullable(),
  parentThreadId: z.string().nullable(),
  originType: z.enum(["spawn", "handoff", "fork"]).nullable().optional(),
  originTurnId: z.string().nullable().optional(),
  rootThreadId: z.string().min(1),
  draftId: z.string().min(1).nullable(),
  spawnDepth: z.number().int().nonnegative(),
  spawnStatus: z.enum(["running", "succeeded", "failed", "cancelled"]).nullable(),
  totalCostUsd: z.string(),
  turnCount: z.number().int().nonnegative(),
  metadata: z.json().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActivityAt: z.string(),
  deletedAt: z.string().nullable(),
});

export type Thread = z.infer<typeof threadSchema>;

export type McpChangeLogMetadata = {
  clientLabel: string;
};

export function readMcpChangeLog(metadata: unknown): McpChangeLogMetadata | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const raw = (metadata as Record<string, unknown>).mcpChangeLog;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const clientLabel = (raw as Record<string, unknown>).clientLabel;
  if (typeof clientLabel !== "string" || clientLabel.trim().length === 0) return null;
  return { clientLabel: clientLabel.trim() };
}

/** An outside client (an MCP change log) runs this chat's turns; Flow never runs a turn on it. */
export function isClientRunChat(metadata: unknown): boolean {
  return (
    !!metadata &&
    typeof metadata === "object" &&
    !Array.isArray(metadata) &&
    Object.hasOwn(metadata, "mcpChangeLog")
  );
}
