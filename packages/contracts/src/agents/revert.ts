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

export const undoRevertRequestSchema = z.strictObject({
  commandId: CommandIdSchema.toLowerCase(),
  revertCommandId: CommandIdSchema.toLowerCase(),
});

export const revertPackageResponseSchema = z.object({
  reverted: z.array(agentFileChangeSchema.extend({ outcome: z.enum(["reverted", "kept"]) })),
  undoable: z.boolean(),
});

export const undoRevertResponseSchema = z.object({
  restored: z.array(z.string()),
  kept: z.array(z.string()),
});

export type RevertPackageRequest = z.infer<typeof revertPackageRequestSchema>;
export type RevertPackageResponse = z.infer<typeof revertPackageResponseSchema>;
export type UndoRevertRequest = z.infer<typeof undoRevertRequestSchema>;
export type UndoRevertResponse = z.infer<typeof undoRevertResponseSchema>;
