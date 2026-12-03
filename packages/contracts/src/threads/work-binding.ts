import { z } from "zod";

export const threadWorkBindingSchema = z.object({
  workId: z.string().min(1),
  draftId: z.string().min(1),
});

export type ThreadWorkBinding = z.infer<typeof threadWorkBindingSchema>;
