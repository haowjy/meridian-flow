import { z } from "zod";
import type { ProjectId, UserId } from "../ids.js";
import type { ProjectDto, ProjectTemplate } from "../projects/index.js";

export type OnboardingQuestionOption = {
  readonly label: string;
  readonly description?: string;
};

export type OnboardingQuestion = {
  readonly id: OnboardingQuestionId;
  readonly question: string;
  readonly options: readonly OnboardingQuestionOption[];
  readonly multiSelect?: boolean;
};

export const ONBOARDING_QUESTIONS = [
  {
    id: "experience",
    question: "Have you written before?",
    options: [
      { label: "Not yet" },
      { label: "For myself" },
      { label: "I publish (online, a serial or books)" },
      { label: "It's my job" },
    ],
  },
  {
    id: "kindOfWork",
    question: "What are you working on?",
    options: [
      { label: "A novel" },
      { label: "A web serial" },
      { label: "Short stories" },
      { label: "A world or setting" },
      { label: "A script" },
      { label: "Non-fiction" },
    ],
  },
  {
    id: "stage",
    question: "Is it new or underway?",
    options: [{ label: "Starting fresh" }, { label: "Already underway" }],
  },
  {
    id: "workingStyle",
    question: "How do you like to work?",
    options: [
      { label: "Plan it out first" },
      { label: "Find it as I go" },
      { label: "Some of both" },
    ],
  },
  {
    id: "helpWanted",
    question: "Where would you like help?",
    multiSelect: true,
    options: [
      { label: "Ideas and plotting" },
      { label: "Drafting" },
      { label: "Revising" },
      { label: "Keeping the world straight" },
      { label: "Honest feedback" },
    ],
  },
] as const satisfies readonly {
  readonly id: string;
  readonly question: string;
  readonly options: readonly OnboardingQuestionOption[];
  readonly multiSelect?: boolean;
}[];

export type OnboardingQuestionId = (typeof ONBOARDING_QUESTIONS)[number]["id"];

export const ONBOARDING_OPEN_PROMPT =
  "Anything else I should know? Your idea, your style, where you're stuck." as const;

export const ONBOARDING_KIND_OF_WORK_TEMPLATES = {
  "A novel": "book",
  "A web serial": "book",
  "Short stories": "book",
  "A world or setting": "world",
  "A script": "script",
  "Non-fiction": "article",
} as const satisfies Record<string, ProjectTemplate>;

const KIND_OF_WORK_TEMPLATES_LOWER: ReadonlyMap<string, ProjectTemplate> = new Map([
  ...Object.entries(ONBOARDING_KIND_OF_WORK_TEMPLATES).map(
    ([label, template]) => [label.toLowerCase(), template] as const,
  ),
  ["world", "world"],
  ["script", "script"],
  ["article", "article"],
  ["nonfiction", "article"],
]);

export function onboardingTemplateFor(kindOfWork: string | null | undefined): ProjectTemplate {
  const normalized = kindOfWork?.trim().toLowerCase() ?? "";
  if (!normalized) return "book";
  return KIND_OF_WORK_TEMPLATES_LOWER.get(normalized) ?? "book";
}

export const onboardingAnswersSchema = z.object({
  experience: z.string().nullish(),
  kindOfWork: z.string().nullish(),
  stage: z.string().nullish(),
  workingStyle: z.string().nullish(),
  helpWanted: z.array(z.string()).nullish(),
}) satisfies z.ZodType<Partial<Record<OnboardingQuestionId, unknown>>>;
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
