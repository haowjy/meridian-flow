import { z } from "zod";
import { CommandIdSchema } from "../commands/index.js";
import { agentFileChangeSchema, agentsLevelSchema, agentsProjectIdSchema } from "./save.js";

export const revertPackageRequestSchema = z
  .strictObject({
    commandId: CommandIdSchema.toLowerCase(),
    projectId: agentsProjectIdSchema.optional(),
    level: agentsLevelSchema,
    folder: z.string(),
    to: z.enum(["saved", "upstream"]),
    paths: z.array(z.string()).optional(),
  })
  .refine(({ level, projectId }) => level !== "project" || projectId !== undefined);

export const revertPackageResponseSchema = z.object({
  reverted: z.array(agentFileChangeSchema.extend({ outcome: z.enum(["reverted", "kept"]) })),
});

export type RevertPackageRequest = z.infer<typeof revertPackageRequestSchema>;
export type RevertPackageResponse = z.infer<typeof revertPackageResponseSchema>;
