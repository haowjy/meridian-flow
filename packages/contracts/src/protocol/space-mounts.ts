import { z } from "zod";
import { apiProjectPath } from "./paths.js";

export const spaceMountModeSchema = z.enum(["read", "edit"]);
export type SpaceMountMode = z.infer<typeof spaceMountModeSchema>;
export const spaceMountSummarySchema = z.object({
  nodeId: z.string(),
  alias: z.string(),
  name: z.string(),
  targetSpaceId: z.string(),
  targetName: z.string(),
  mode: spaceMountModeSchema,
  writable: z.boolean(),
});
export const personalMountSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("self") }),
  z.object({ state: z.literal("attached"), mount: spaceMountSummarySchema }),
  z.object({ state: z.literal("detached"), mount: spaceMountSummarySchema }),
]);
export type PersonalMount = z.infer<typeof personalMountSchema>;

export const projectMountsResponseSchema = z.object({
  mounts: z.array(spaceMountSummarySchema),
  personal: personalMountSchema,
});
export type ProjectMountsResponse = z.infer<typeof projectMountsResponseSchema>;
export type SpaceMountSummary = z.infer<typeof spaceMountSummarySchema>;

export const extractToSpaceRequestSchema = z.object({
  folderPath: z.string().min(1).max(2048),
  title: z.string().trim().min(1).max(255),
  alias: z.string().trim().min(1).max(255).optional(),
  mode: spaceMountModeSchema.optional(),
});
export type ExtractToSpaceRequest = z.infer<typeof extractToSpaceRequestSchema>;

export const extractToSpaceResponseSchema = z.object({
  targetSpace: z.object({ id: z.string(), title: z.string() }),
  mount: spaceMountSummarySchema,
  extractedDocumentCount: z.int().nonnegative(),
});
export type ExtractToSpaceResponse = z.infer<typeof extractToSpaceResponseSchema>;

export function apiExtractToSpacePath(projectId: string): string {
  return `${apiProjectPath(projectId)}/extract-to-space`;
}

export const attachSpaceMountSchema = z.object({
  targetSpaceId: z.uuid(),
  alias: z.string().optional(),
  mode: spaceMountModeSchema,
});

export type AttachSpaceMountInput = z.infer<typeof attachSpaceMountSchema>;

export const updateSpaceMountSchema = z
  .object({
    alias: z.string().optional(),
    mode: spaceMountModeSchema.optional(),
    restore: z.literal(true).optional(),
  })
  .refine((value) => Object.keys(value).length > 0);

export type UpdateSpaceMountInput = z.infer<typeof updateSpaceMountSchema>;

export const updatePersonalMountSchema = z.object({
  detached: z.boolean(),
});

export type UpdatePersonalMountInput = z.infer<typeof updatePersonalMountSchema>;

export function apiProjectMountsPath(projectId: string): string {
  return `${apiProjectPath(projectId)}/mounts`;
}

export function apiPersonalMountPath(projectId: string): string {
  return `${apiProjectMountsPath(projectId)}/personal`;
}
