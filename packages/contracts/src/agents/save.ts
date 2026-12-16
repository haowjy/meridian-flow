import { z } from "zod";
import { isUuid } from "../request-id.js";
import type { AgentsLevel } from "./location.js";

export const agentsLevelSchema = z.enum(["user", "project"]);

export interface AgentFinding {
  file: string;
  code: string;
  severity: "error" | "warning" | "info";
  path: (string | number)[];
  message: string;
  dependencyUrl?: string;
  restrictionLost?: boolean;
}
export const agentFindingSchema = z.object({
  file: z.string(),
  code: z.string(),
  severity: z.enum(["error", "warning", "info"]),
  path: z.array(z.union([z.string(), z.number()])),
  message: z.string(),
  dependencyUrl: z.string().optional(),
  restrictionLost: z.boolean().optional(),
}) satisfies z.ZodType<AgentFinding>;

export const shownFindings = <T extends Pick<AgentFinding, "severity">>(
  findings: readonly T[],
): T[] => findings.filter((finding) => finding.severity !== "info");

export interface AgentFileChange {
  path: string;
  change: "added" | "changed" | "deleted";
}
export const agentFileChangeSchema = z.object({
  path: z.string(),
  change: z.enum(["added", "changed", "deleted"]),
}) satisfies z.ZodType<AgentFileChange>;

export type AgentPackageState = "saved" | "unsaved" | "removed";

const packageImportSchema = z.object({
  title: z.string(),
  url: z.string().nullable(),
  version: z.string().nullable(),
  commit: z.string(),
  chosen: z.boolean(),
  uploadName: z.string().optional(),
  requiredBy: z.array(z.string()),
  deleted: z.array(z.string()),
  undoable: z.boolean(),
});

export interface AgentPackageStatus {
  level: AgentsLevel;
  folder: string;
  state: AgentPackageState;
  editDigest: string | null;
  import: z.infer<typeof packageImportSchema> | null;
  savedAt: string | null;
  saveId: string | null;
  undoneSaveIds: string[];
  undoable: { saveId: string; at: string; by: "writer" | "ai" } | null;
  changes: AgentFileChange[];
  findings: AgentFinding[];
}
export const agentPackageStatusSchema = z.object({
  level: agentsLevelSchema,
  folder: z.string(),
  state: z.enum(["saved", "unsaved", "removed"]),
  editDigest: z.string().nullable(),
  import: packageImportSchema.nullable(),
  savedAt: z.string().nullable(),
  saveId: z.string().nullable(),
  undoneSaveIds: z.array(z.string()),
  undoable: z
    .object({ saveId: z.string(), at: z.string(), by: z.enum(["writer", "ai"]) })
    .nullable(),
  changes: z.array(agentFileChangeSchema),
  findings: z.array(agentFindingSchema),
}) satisfies z.ZodType<AgentPackageStatus>;

export interface SaveOutcome {
  level: AgentsLevel;
  folder: string;
  // Stored chat receipts can still contain "failed".
  outcome: "saved" | "failed" | "unchanged";
  saveId?: string;
  changes: AgentFileChange[];
  findings: AgentFinding[];
  kept: string[];
  leftOut: string[];
  renamed: string[];
}
export const saveOutcomeSchema = z.object({
  level: agentsLevelSchema,
  folder: z.string(),
  outcome: z.enum(["saved", "failed", "unchanged"]),
  saveId: z.string().optional(),
  changes: z.array(agentFileChangeSchema),
  findings: z.array(agentFindingSchema),
  kept: z.array(z.string()),
  leftOut: z.array(z.string()),
  renamed: z.array(z.string()),
}) satisfies z.ZodType<SaveOutcome>;

export const agentsProjectIdSchema = z
  .string()
  .refine((value): boolean => isUuid(value), "must be a canonical UUID")
  .toLowerCase();

export const saveAgentsRequestSchema = z.strictObject({
  projectId: agentsProjectIdSchema.optional(),
  packages: z.union([
    z.literal("all"),
    z.array(z.strictObject({ level: agentsLevelSchema, folder: z.string() })),
  ]),
});
export type SaveAgentsRequest = z.infer<typeof saveAgentsRequestSchema>;
export const saveAgentsResponseSchema = z.object({ outcomes: z.array(saveOutcomeSchema) });

export const undoSaveRequestSchema = z.strictObject({
  projectId: agentsProjectIdSchema.optional(),
  level: agentsLevelSchema,
  saveId: z.string().refine((value): boolean => isUuid(value), "must be a canonical UUID"),
});
export const undoSaveResponseSchema = z.object({
  undone: z.boolean(),
  reason: z.enum(["already-undone", "later-save", "not-undoable", "not-found"]).nullable(),
});
export type UndoSaveResponse = z.infer<typeof undoSaveResponseSchema>;
