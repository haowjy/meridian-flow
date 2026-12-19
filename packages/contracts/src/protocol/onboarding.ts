import { z } from "zod";
import type { ProjectId, UserId } from "../ids.js";
import type { ProjectDto, ProjectTemplate } from "../projects/index.js";

export type OnboardingQuestionOption = {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly template?: ProjectTemplate;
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
      { id: "not_yet", label: "Not yet" },
      { id: "for_myself", label: "For myself" },
      { id: "publish", label: "I publish (online, a serial or books)" },
      { id: "job", label: "It's my job" },
    ],
  },
  {
    id: "kindOfWork",
    question: "What are you working on?",
    options: [
      { id: "novel", label: "A novel", template: "book" },
      { id: "web_serial", label: "A web serial", template: "book" },
      { id: "short_stories", label: "Short stories", template: "book" },
      { id: "world", label: "A world or setting", template: "world" },
      { id: "script", label: "A script", template: "script" },
      { id: "non_fiction", label: "Non-fiction", template: "article" },
    ],
  },
  {
    id: "stage",
    question: "Is it new or underway?",
    options: [
      { id: "fresh", label: "Starting fresh" },
      { id: "underway", label: "Already underway" },
    ],
  },
  {
    id: "workingStyle",
    question: "How do you like to work?",
    options: [
      { id: "plan", label: "Plan it out first" },
      { id: "pantser", label: "Find it as I go" },
      { id: "both", label: "Some of both" },
    ],
  },
  {
    id: "helpWanted",
    question: "Where would you like help?",
    multiSelect: true,
    options: [
      { id: "ideas", label: "Ideas and plotting" },
      { id: "drafting", label: "Drafting" },
      { id: "revising", label: "Revising" },
      { id: "worldbuilding", label: "Keeping the world straight" },
      { id: "feedback", label: "Honest feedback" },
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

const KIND_OF_WORK_QUESTION = ONBOARDING_QUESTIONS.find((item) => item.id === "kindOfWork");
const STAGE_QUESTION = ONBOARDING_QUESTIONS.find((item) => item.id === "stage");
const UNDERWAY_OPTION = STAGE_QUESTION?.options.find((option) => option.id === "underway");

const KIND_OF_WORK_TEMPLATES_LOWER: ReadonlyMap<string, ProjectTemplate> = new Map([
  ...(KIND_OF_WORK_QUESTION?.options.flatMap((option) =>
    "template" in option
      ? ([
          [option.label.toLowerCase(), option.template],
          [option.id.toLowerCase(), option.template],
        ] as const)
      : [],
  ) ?? []),
  ["article", "article"],
  ["nonfiction", "article"],
]);

export function onboardingTemplateFor(kindOfWork: string | null | undefined): ProjectTemplate {
  const normalized = kindOfWork?.trim().toLowerCase() ?? "";
  if (!normalized) return "book";
  return KIND_OF_WORK_TEMPLATES_LOWER.get(normalized) ?? "book";
}

export function isUnderwayStage(stage: string | null | undefined): boolean {
  const normalized = stage?.trim().toLowerCase() ?? "";
  if (!normalized || !UNDERWAY_OPTION) return false;
  return (
    normalized === UNDERWAY_OPTION.label.toLowerCase() ||
    normalized === UNDERWAY_OPTION.id.toLowerCase()
  );
}

const MAX_TITLE_WORDS = 6;
const MAX_TITLE_LENGTH = 60;

export function titleFromOnboardingIdea(idea: string | null | undefined): string {
  const normalized = idea?.replace(/\s+/g, " ").trim() ?? "";
  if (!normalized) return "Untitled";

  const words = normalized.split(" ");
  const chosen: string[] = [];
  let length = 0;
  for (const word of words) {
    if (chosen.length >= MAX_TITLE_WORDS) break;
    const nextLength = length === 0 ? word.length : length + 1 + word.length;
    if (chosen.length > 0 && nextLength > MAX_TITLE_LENGTH) break;
    chosen.push(word);
    length = nextLength;
  }

  let title = chosen.join(" ");
  if (title.length > MAX_TITLE_LENGTH) {
    title = title.slice(0, MAX_TITLE_LENGTH).trimEnd();
  }
  const truncated = chosen.length < words.length || title.length < normalized.length;
  if (truncated) {
    title = title.replace(/[,;:.!?\-–—]+$/u, "").trimEnd();
  }
  return title || "Untitled";
}

export const onboardingAnswersSchema = z.object({
  experience: z.string().nullish(),
  kindOfWork: z.string().nullish(),
  stage: z.string().nullish(),
  workingStyle: z.string().nullish(),
  helpWanted: z.preprocess(
    (value) => (typeof value === "string" ? [value] : value),
    z.array(z.string()).nullish(),
  ),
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
