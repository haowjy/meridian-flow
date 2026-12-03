import { z } from "zod";

export const chatStateKindSchema = z.enum(["working", "needs_you", "your_turn"]);
export type ChatStateKind = z.infer<typeof chatStateKindSchema>;

export const chatNeedsYouReasonSchema = z.enum(["ask", "credits_exhausted"]);
export type ChatNeedsYouReason = z.infer<typeof chatNeedsYouReasonSchema>;

export const chatStateSchema = z.object({
  state: chatStateKindSchema,
  reason: chatNeedsYouReasonSchema.nullable(),
  coldAt: z.string().nullable(),
  toReview: z.number().int().nonnegative(),
});

export type ChatState = z.infer<typeof chatStateSchema>;

export const NEUTRAL_CHAT_STATE: ChatState = {
  state: "your_turn",
  reason: null,
  coldAt: null,
  toReview: 0,
};
