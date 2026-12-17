import { z } from "zod";

export const compactControlBodySchema = z.object({
  kind: z.literal("compact"),
  instructions: z.string().optional(),
  editOfTurnId: z.string().min(1).optional(),
});

export const controlBodySchema = compactControlBodySchema;

export type ControlBody = z.infer<typeof controlBodySchema>;
