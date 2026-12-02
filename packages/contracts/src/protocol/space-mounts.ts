import { z } from "zod";
import { apiProjectPath } from "./paths.js";

export const spaceMountModeSchema = z.enum(["read", "edit"]);
export const spaceMountsSchema = z.array(
  z.object({
    nodeId: z.string(),
    alias: z.string(),
    name: z.string(),
    targetSpaceId: z.string(),
    targetName: z.string(),
    mode: spaceMountModeSchema,
  }),
);

export const attachSpaceMountSchema = z.object({
  targetSpaceId: z.uuid(),
  alias: z.string().optional(),
  mode: spaceMountModeSchema,
});

export const updateSpaceMountSchema = z
  .object({
    alias: z.string().optional(),
    mode: spaceMountModeSchema.optional(),
    restore: z.literal(true).optional(),
  })
  .refine((value) => Object.keys(value).length > 0);

export function apiProjectMountsPath(projectId: string): string {
  return `${apiProjectPath(projectId)}/mounts`;
}
