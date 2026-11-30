import { z } from "zod";

export const ASK_UPDATED_EVENT = "meridian.ask" as const;

const askOptionSchema = z.strictObject({
  label: z.string().min(1),
  description: z.string().min(1).optional(),
});

const askQuestionSchema = z
  .strictObject({
    question: z.string().min(1),
    options: z.array(askOptionSchema).min(2).max(4),
    recommended: z.string().min(1).optional(),
  })
  .superRefine((item, ctx) => {
    if (
      item.recommended !== undefined &&
      !item.options.some((option) => option.label === item.recommended)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["recommended"],
        message: "Recommended option must match an option label",
      });
    }
  });

// One ask_user call takes at most this many questions; an ask merged from several calls in
// one batch holds all of them.
export const MAX_ASK_QUESTIONS = 4;

export const askUserInputSchema = z.strictObject({
  questions: z.array(askQuestionSchema).min(1).max(MAX_ASK_QUESTIONS),
});

export const questionAskPayloadSchema = z.strictObject({
  questions: z.array(askQuestionSchema).min(1),
});

const optionAnswerSchema = z.strictObject({ kind: z.literal("option"), label: z.string().min(1) });
const textAnswerSchema = z.strictObject({ kind: z.literal("text"), text: z.string().min(1) });
const skippedAnswerSchema = z.strictObject({ kind: z.literal("skipped") });

export const questionAnswerSchema = z.discriminatedUnion("kind", [
  optionAnswerSchema,
  textAnswerSchema,
  skippedAnswerSchema,
]);

export const askAnswerSchema = z.strictObject({
  kind: z.literal("answers"),
  answers: z.array(questionAnswerSchema).min(1),
});

const cancelledResolutionSchema = z.strictObject({ kind: z.literal("cancelled") });
// The writer sent a chat message instead of answering; the ask is settled and resumes like an answered one
const repliedResolutionSchema = z.strictObject({ kind: z.literal("replied") });
const answeredResolutionSchema = z.union([askAnswerSchema, repliedResolutionSchema]);

export const askResolutionSchema = z.union([answeredResolutionSchema, cancelledResolutionSchema]);

export const askLifecycleSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending"), resolution: z.null(), resolvedAt: z.null() }),
  z.object({ status: z.literal("open"), resolution: z.null(), resolvedAt: z.null() }),
  z.object({
    status: z.literal("answered"),
    resolution: answeredResolutionSchema,
    resolvedAt: z.string().datetime(),
  }),
  z.object({
    status: z.literal("cancelled"),
    resolution: cancelledResolutionSchema,
    resolvedAt: z.string().datetime(),
  }),
]);

const threadAskIdentitySchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  payload: questionAskPayloadSchema,
  createdAt: z.string().datetime(),
});

export const threadAskSchema = z.intersection(threadAskIdentitySchema, askLifecycleSchema);

export type QuestionAskPayload = z.infer<typeof questionAskPayloadSchema>;
export type AskResolution = z.infer<typeof askResolutionSchema>;
export type AskStatus = z.infer<typeof askLifecycleSchema>["status"];

// Server-only: the ask_user calls merged into one ask, in order, with how many questions each added
export type AskToolCall = { toolCallId: string; questions: number };

export type AskContinuationState = "pending" | "done" | "cancelled";
export type ThreadAsk = z.infer<typeof threadAskSchema>;

export type AskAnswer = z.infer<typeof askAnswerSchema>;
export type QuestionAnswer = z.infer<typeof questionAnswerSchema>;
