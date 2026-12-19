import type { OnboardingAnswers } from "@meridian/contracts/protocol";
import { isUnderwayStage, ONBOARDING_QUESTIONS } from "@meridian/contracts/protocol";
import type { QuestionAnswer } from "@meridian/contracts/threads";
import type { QuestionDraft, QuestionEntry } from "@/features/chat/ask/AskTakeover";

export type WelcomeStage = "questions" | "upload" | "idea";

export type WelcomeDraftState = {
  stage: WelcomeStage;
  progress: number;
  editing: number | null;
  entries: readonly QuestionEntry[];
  uploadsSeen: boolean;
  ideaText: string;
};

export const QUESTION_COUNT = ONBOARDING_QUESTIONS.length;

const STORAGE_PREFIX = "meridian:welcome-draft:v2:";
const STAGE_QUESTION_INDEX = ONBOARDING_QUESTIONS.findIndex((item) => item.id === "stage");

function emptyQuestionEntries(): QuestionEntry[] {
  return ONBOARDING_QUESTIONS.map(() => ({ choice: null, words: "" }));
}

export function initialWelcomeState(): WelcomeDraftState {
  return {
    stage: "questions",
    progress: 0,
    editing: 0,
    entries: emptyQuestionEntries(),
    uploadsSeen: false,
    ideaText: "",
  };
}

export function answersFromEntries(
  entries: readonly QuestionEntry[],
  count: number = entries.length,
): QuestionAnswer[] {
  return entries.slice(0, count).map((entry) => entry.choice ?? { kind: "skipped" });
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

export function entriesToOnboardingAnswers(
  entries: readonly QuestionEntry[],
  progress: number,
): OnboardingAnswers {
  const result: OnboardingAnswers = {};
  const count = Math.min(progress, ONBOARDING_QUESTIONS.length);
  for (let i = 0; i < count; i++) {
    const question = ONBOARDING_QUESTIONS[i];
    const answer = entries[i]?.choice ?? undefined;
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

export function isUnderwayEntries(entries: readonly QuestionEntry[], progress: number): boolean {
  if (STAGE_QUESTION_INDEX < 0 || progress <= STAGE_QUESTION_INDEX) return false;
  const stage = entries[STAGE_QUESTION_INDEX]?.choice;
  if (stage?.kind !== "option") return false;
  return isUnderwayStage(stage.label);
}

function finishQuestions(
  state: WelcomeDraftState,
  nextEntries: readonly QuestionEntry[],
): WelcomeDraftState {
  const underway = isUnderwayEntries(nextEntries, QUESTION_COUNT);
  let nextStage: WelcomeStage;
  if (underway && !state.uploadsSeen) {
    nextStage = "upload";
  } else if (!underway && state.stage === "upload") {
    nextStage = "idea";
  } else if (state.stage === "questions") {
    nextStage = "idea";
  } else {
    nextStage = state.stage;
  }
  return {
    ...state,
    stage: nextStage,
    progress: QUESTION_COUNT,
    editing: null,
    entries: nextEntries,
  };
}

export function beginEditingQuestion(state: WelcomeDraftState, index: number): WelcomeDraftState {
  if (index < 0 || index >= QUESTION_COUNT) return state;
  return { ...state, editing: index };
}

export function updateQuestionDraft(
  state: WelcomeDraftState,
  draft: QuestionDraft,
): WelcomeDraftState {
  return { ...state, editing: draft.step, entries: draft.entries };
}

export function commitQuestionStep(
  state: WelcomeDraftState,
  step: number,
  nextEntries: readonly QuestionEntry[],
): WelcomeDraftState {
  const nextProgress = Math.max(state.progress, step + 1);
  if (nextProgress >= QUESTION_COUNT) {
    return finishQuestions(state, nextEntries);
  }
  return {
    ...state,
    progress: nextProgress,
    editing: nextProgress,
    entries: nextEntries,
  };
}

export function completeQuestions(
  state: WelcomeDraftState,
  nextEntries: readonly QuestionEntry[],
): WelcomeDraftState {
  return finishQuestions(state, nextEntries);
}

export function completeUploadStep(state: WelcomeDraftState): WelcomeDraftState {
  return { ...state, stage: "idea", uploadsSeen: true };
}

export function reopenUploadStep(state: WelcomeDraftState): WelcomeDraftState {
  return { ...state, stage: "upload", editing: null };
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
    const stage: WelcomeStage =
      parsed.stage === "questions" || parsed.stage === "upload" || parsed.stage === "idea"
        ? parsed.stage
        : "questions";
    const entries =
      Array.isArray(parsed.entries) &&
      parsed.entries.length === QUESTION_COUNT &&
      parsed.entries.every(isQuestionEntry)
        ? parsed.entries
        : emptyQuestionEntries();
    const progress =
      typeof parsed.progress === "number" &&
      Number.isInteger(parsed.progress) &&
      parsed.progress >= 0 &&
      parsed.progress <= QUESTION_COUNT
        ? parsed.progress
        : 0;
    const editing =
      parsed.editing === null
        ? null
        : typeof parsed.editing === "number" &&
            Number.isInteger(parsed.editing) &&
            parsed.editing >= 0 &&
            parsed.editing < QUESTION_COUNT
          ? parsed.editing
          : null;
    const uploadsSeen = parsed.uploadsSeen === true;
    const ideaText = typeof parsed.ideaText === "string" ? parsed.ideaText : "";

    if (stage !== "questions" && progress < QUESTION_COUNT) {
      return {
        stage: "questions",
        progress,
        editing: editing ?? progress,
        entries,
        uploadsSeen: false,
        ideaText,
      };
    }
    if (stage === "questions" && editing === null) {
      return {
        stage,
        progress,
        editing: Math.min(progress, QUESTION_COUNT - 1),
        entries,
        uploadsSeen,
        ideaText,
      };
    }
    return { stage, progress, editing, entries, uploadsSeen, ideaText };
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
