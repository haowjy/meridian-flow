import { z } from "zod";

export const renameThreadRequestSchema = z
  .object({
    title: z.string().trim().min(1),
  })
  .strict();
