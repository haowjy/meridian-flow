import { z } from "zod";
import type { ProjectId, UserId } from "../ids.js";
import type { ProjectDto, ProjectTemplate } from "../projects/index.js";

export const onboardingAnswersSchema = z.object({
  experience: z.string().nullish(),
  kindOfWork: z.string().nullish(),
  stage: z.string().nullish(),
  workingStyle: z.string().nullish(),
  helpWanted: z.array(z.string()).nullish(),
});
export type OnboardingAnswers = z.infer<typeof onboardingAnswersSchema>;

export const completeOnboardingBodySchema = z.object({
  id: z.string().optional(),
  answers: onboardingAnswersSchema.nullish(),
  idea: z.string().nullish(),
});
export type CompleteOnboardingBody = z.infer<typeof completeOnboardingBodySchema>;

export const completeOnboardingRequestSchema = completeOnboardingBodySchema.extend({
  commandId: z.string().uuid(),
});
export type CompleteOnboardingRequest = z.infer<typeof completeOnboardingRequestSchema>;

export type CompleteOnboardingResponse = {
  projectId: ProjectId;
  project: ProjectDto;
  template: ProjectTemplate;
  onboardedAt: string;
};

export const resetOnboardingRequestSchema = z.object({
  user: z.string().trim().min(1).optional(),
});
export type ResetOnboardingRequest = z.infer<typeof resetOnboardingRequestSchema>;

export const resetOnboardingResponseSchema = z.object({
  userId: z.string().uuid(),
  email: z.string(),
  onboardedAt: z.null(),
});
export type ResetOnboardingResponse = Omit<
  z.infer<typeof resetOnboardingResponseSchema>,
  "userId"
> & { userId: UserId };
