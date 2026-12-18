import type { OnboardingAnswers, OnboardingQuestion } from "@meridian/contracts/protocol";
import { ONBOARDING_QUESTIONS } from "@meridian/contracts/protocol";
import type { QuestionAnswer } from "@meridian/contracts/threads";
import type { OpenAsk } from "@meridian/thread-client";
import type { QuestionDraft, QuestionEntry } from "@/features/chat/ask/AskTakeover";

export type WelcomeStage = "questions" | "upload" | "idea";

export type WelcomeDraftState = {
  stage: WelcomeStage;
  draft: QuestionDraft;
  answers: readonly QuestionAnswer[] | null;
  ideaText: string;
};

const QUESTIONS: readonly OnboardingQuestion[] = ONBOARDING_QUESTIONS;

export const WELCOME_OPEN_ASK: OpenAsk = {
  ask: {
    id: "welcome-onboarding",
    threadId: "welcome",
    turnId: "welcome-1",
    status: "open",
    resolution: null,
    resolvedAt: null,
    payload: {
      questions: QUESTIONS.map((item) => ({
        question: item.question,
        options: item.options.map((option) => ({
          label: option.label,
          ...(option.description ? { description: option.description } : {}),
        })),
        ...(item.multiSelect ? { multiSelect: true } : {}),
      })),
    },
    createdAt: "",
  },
  attempt: null,
};

const STORAGE_PREFIX = "meridian:welcome-draft:v1:";
const STAGE_QUESTION_INDEX = ONBOARDING_QUESTIONS.findIndex((item) => item.id === "stage");
const UNDERWAY_LABEL = "Already underway";
const MAX_TITLE_WORDS = 6;
const MAX_TITLE_LENGTH = 60;

export function emptyQuestionDraft(): QuestionDraft {
  return {
    step: 0,
    entries: ONBOARDING_QUESTIONS.map(() => ({ choice: null, words: "" })),
  };
}

export function initialWelcomeState(): WelcomeDraftState {
  return {
    stage: "questions",
    draft: emptyQuestionDraft(),
    answers: null,
    ideaText: "",
  };
}

function singleAnswerValue(answer: QuestionAnswer | undefined): string | null {
  if (!answer) return null;
  switch (answer.kind) {
    case "option":
      return answer.label.trim() || null;
    case "text":
      return answer.text.trim() || null;
    case "options": {
      const joined = [...answer.labels, ...(answer.text ? [answer.text] : [])]
        .map((item) => item.trim())
        .filter(Boolean)
        .join(", ");
      return joined || null;
    }
    case "skipped":
      return null;
  }
}

function multiAnswerValues(answer: QuestionAnswer | undefined): string[] | null {
  if (!answer || answer.kind === "skipped") return null;
  const raw =
    answer.kind === "options"
      ? [...answer.labels, ...(answer.text ? [answer.text] : [])]
      : answer.kind === "option"
        ? [answer.label]
        : [answer.text];
  const cleaned = raw.map((item) => item.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : null;
}

export function answersToOnboardingAnswers(answers: readonly QuestionAnswer[]): OnboardingAnswers {
  const result: OnboardingAnswers = {};
  for (let i = 0; i < ONBOARDING_QUESTIONS.length; i++) {
    const question = ONBOARDING_QUESTIONS[i];
    const answer = answers[i];
    if (!question || !answer) continue;
    if (question.id === "helpWanted") {
      const values = multiAnswerValues(answer);
      if (values) result.helpWanted = values;
    } else {
      const value = singleAnswerValue(answer);
      if (value) result[question.id] = value;
    }
  }
  return result;
}

export function isUnderwayAnswer(answers: readonly QuestionAnswer[] | null): boolean {
  if (!answers || STAGE_QUESTION_INDEX < 0) return false;
  const stage = answers[STAGE_QUESTION_INDEX];
  if (!stage) return false;
  if (stage.kind === "option") {
    return stage.label.trim().toLowerCase() === UNDERWAY_LABEL.toLowerCase();
  }
  return false;
}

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

function isQuestionAnswer(value: unknown): value is QuestionAnswer {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  switch (candidate.kind) {
    case "option":
      return typeof candidate.label === "string";
    case "options":
      return (
        Array.isArray(candidate.labels) &&
        candidate.labels.every((item) => typeof item === "string") &&
        (candidate.text === undefined || typeof candidate.text === "string")
      );
    case "text":
      return typeof candidate.text === "string";
    case "skipped":
      return true;
    default:
      return false;
  }
}

function isQuestionEntry(value: unknown): value is QuestionEntry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.words === "string" &&
    (candidate.choice === null || isQuestionAnswer(candidate.choice))
  );
}

export function readWelcomeDraft(accountId: string): WelcomeDraftState {
  if (typeof window === "undefined") return initialWelcomeState();
  try {
    const raw = window.sessionStorage.getItem(`${STORAGE_PREFIX}${accountId}`);
    if (!raw) return initialWelcomeState();
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const stage =
      parsed.stage === "questions" || parsed.stage === "upload" || parsed.stage === "idea"
        ? parsed.stage
        : "questions";
    const draftRaw = parsed.draft as Record<string, unknown> | undefined;
    const entries =
      Array.isArray(draftRaw?.entries) &&
      draftRaw.entries.length === ONBOARDING_QUESTIONS.length &&
      draftRaw.entries.every(isQuestionEntry)
        ? draftRaw.entries
        : emptyQuestionDraft().entries;
    const step =
      typeof draftRaw?.step === "number" &&
      Number.isInteger(draftRaw.step) &&
      draftRaw.step >= 0 &&
      draftRaw.step < ONBOARDING_QUESTIONS.length
        ? draftRaw.step
        : 0;
    const answers =
      Array.isArray(parsed.answers) &&
      parsed.answers.length === ONBOARDING_QUESTIONS.length &&
      parsed.answers.every(isQuestionAnswer)
        ? parsed.answers
        : null;
    const ideaText = typeof parsed.ideaText === "string" ? parsed.ideaText : "";
    if (stage !== "questions" && !answers) {
      return { stage: "questions", draft: { step, entries }, answers: null, ideaText };
    }
    return { stage, draft: { step, entries }, answers, ideaText };
  } catch {
    return initialWelcomeState();
  }
}

export function writeWelcomeDraft(accountId: string, state: WelcomeDraftState): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(`${STORAGE_PREFIX}${accountId}`, JSON.stringify(state));
  } catch {
    // Session storage can be unavailable in private contexts.
  }
}

export function clearWelcomeDraft(accountId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(`${STORAGE_PREFIX}${accountId}`);
  } catch {
    // Ignore storage removal errors.
  }
}
