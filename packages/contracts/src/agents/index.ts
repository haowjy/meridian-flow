import { z } from "zod";
import { isUuid } from "../request-id.js";
import { threadOverridesSchema } from "../threads/thread.js";
import {
  type InvocationPatch,
  type ReasoningLevel,
  reasoningLevelSchema,
} from "./execution-knobs.js";
import type { AgentsLevel } from "./location.js";
import {
  type AgentFinding,
  type AgentPackageStatus,
  agentFindingSchema,
  agentPackageStatusSchema,
  agentsLevelSchema,
} from "./save.js";

export * from "./execution-knobs.js";
export * from "./imports.js";
export * from "./location.js";
export * from "./revert.js";
export * from "./save.js";
export * from "./tool-policy.js";

export const DEFAULT_AGENT_SLUG = "general";

export const agentSelectionSchema = z.strictObject({
  slug: z.string().min(1),
  definitionRevisionId: z
    .string()
    .refine((value): boolean => isUuid(value), "must be a canonical UUID")
    .toLowerCase(),
});
export type AgentSelection = z.infer<typeof agentSelectionSchema>;

export function sameAgent(
  left: AgentSelection | null | undefined,
  right: AgentSelection | null | undefined,
): boolean {
  return left?.definitionRevisionId === right?.definitionRevisionId && left?.slug === right?.slug;
}

export type AgentLevel = "builtin" | "user" | "project";
const agentModelDefaultSchema = z.object({
  model: z.string(),
  effort: reasoningLevelSchema.nullable(),
  when: z.string().nullable().optional(),
});
export type AgentModelDefault = z.infer<typeof agentModelDefaultSchema>;

export interface AgentCatalogItem {
  selection: AgentSelection | null;
  slug: string;
  path: string | null;
  name: string;
  description: string;
  model: string | null;
  effort: ReasoningLevel | null;
  modelDefaults?: AgentModelDefault[];
  nameWarnings?: AgentFinding[];
  primary: boolean;
  level: AgentLevel;
  shadows: AgentLevel[];
  unavailableReasons: string[];
}
export interface AgentCatalog {
  agents: AgentCatalogItem[];
}

const agentLevelSchema = z.enum(["builtin", "user", "project"]);
export const agentCatalogSchema = z.object({
  agents: z.array(
    z.object({
      selection: agentSelectionSchema.nullable(),
      slug: z.string().min(1),
      path: z.string().nullable(),
      name: z.string(),
      description: z.string(),
      model: z.string().nullable(),
      effort: reasoningLevelSchema.nullable(),
      modelDefaults: z.array(agentModelDefaultSchema).optional(),
      nameWarnings: z.array(agentFindingSchema).optional(),
      primary: z.boolean(),
      level: agentLevelSchema,
      shadows: z.array(agentLevelSchema),
      unavailableReasons: z.array(z.string()),
    }),
  ),
}) satisfies z.ZodType<AgentCatalog>;

export interface AgentFileStatus {
  kind: "agent" | "skill";
  slug: string;
  level: AgentLevel;
  path: string;
  unavailableReasons: string[];
  nameWarnings: AgentFinding[];
  savedNameWarnings: AgentFinding[];
  saved: boolean;
  pickable: boolean;
  shadows: AgentLevel[];
  hiddenBy: AgentLevel | null;
  change: "added" | "changed" | null;
  upstream?: "same" | "edited" | "added";
}
export interface AgentPackageActionHead {
  level: AgentsLevel;
  folder: string;
  commandId: string;
}

export interface AgentFiles {
  files: AgentFileStatus[];
  packages: AgentPackageStatus[];
  actionHeads?: AgentPackageActionHead[];
}
export const agentFilesSchema = z.object({
  files: z.array(
    z.object({
      kind: z.enum(["agent", "skill"]),
      slug: z.string().min(1),
      level: agentLevelSchema,
      path: z.string().min(1),
      unavailableReasons: z.array(z.string()),
      nameWarnings: z.array(agentFindingSchema),
      savedNameWarnings: z.array(agentFindingSchema),
      saved: z.boolean(),
      pickable: z.boolean(),
      shadows: z.array(agentLevelSchema),
      hiddenBy: agentLevelSchema.nullable(),
      change: z.enum(["added", "changed"]).nullable(),
      upstream: z.enum(["same", "edited", "added"]).optional(),
    }),
  ),
  packages: z.array(agentPackageStatusSchema),
  actionHeads: z
    .array(z.object({ level: agentsLevelSchema, folder: z.string(), commandId: z.uuid() }))
    .optional(),
}) satisfies z.ZodType<AgentFiles>;
export const savedAgentFileQuerySchema = z.object({ level: agentLevelSchema, path: z.string() });
export const savedAgentFileSchema = z.object({ text: z.string() });

export const threadAgentSchema = z.object({
  selection: agentSelectionSchema,
  name: z.string(),
  description: z.string(),
  text: z.string(),
  stale: z.boolean(),
  model: z.string(),
  effort: reasoningLevelSchema.nullable(),
  overrides: threadOverridesSchema.optional(),
  defaultModel: z.string().optional(),
  defaultEffort: reasoningLevelSchema.nullable().optional(),
  modelDefaults: z.array(agentModelDefaultSchema).optional(),
  nameWarnings: z.array(agentFindingSchema).optional(),
  unavailableReasons: z.array(z.string()),
});
export type ThreadAgent = z.infer<typeof threadAgentSchema>;

export interface InvocationOverlay {
  appendSystemPrompt?: string;
  overrides?: InvocationPatch;
}

export const GENERIC_SUBAGENT_SLUG = "subagent";
export const GENERIC_SUBAGENT_NAME = "Subagent";
export const GENERIC_AGENT_BODY = "";
