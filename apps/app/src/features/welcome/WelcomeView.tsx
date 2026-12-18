import { plural, t } from "@lingui/core/macro";
import { ONBOARDING_OPEN_PROMPT, onboardingTemplateFor } from "@meridian/contracts/protocol";
import { type AskAnswer, NO_OVERRIDES, type QuestionAnswer } from "@meridian/contracts/threads";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { UploadCloud } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { markOptimisticallyOnboarded } from "@/client/account/onboarding-state";
import {
  type ComposerSubmitEnvelope,
  plainComposerDoc,
  serializeComposerText,
} from "@/client/chat-submissions/composer-document";
import { useCommandDriver } from "@/client/commands/driver-context";
import { submitCommand } from "@/client/commands/submit";
import {
  ONBOARDING_COMPLETE_KIND,
  type OnboardingCompleteBody,
  pendingProject,
  projectLane,
} from "@/client/query/project-commands";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { useThreadActions } from "@/client/stores";
import { notifyFailure } from "@/components/app/failure-toast";
import { MeridianMark } from "@/components/app/MeridianMark";
import { Button } from "@/components/ui/button";
import { AccountMenu } from "@/features/account/AccountMenu";
import { AskReceiptView } from "@/features/chat/ask/AskReceipt";
import {
  AskBar,
  AskTakeover,
  type QuestionDraft,
  type QuestionEntry,
} from "@/features/chat/ask/AskTakeover";
import { ChatColumn } from "@/features/chat/ChatColumn";
import { ChatSurface, useChatSurfaceBottomInset } from "@/features/chat/ChatSurface";
import { Composer } from "@/features/chat/composer";
import { sendProjectChat } from "@/features/chat/send-project-chat";
import { useImportCoordinator } from "@/features/import/ImportsProvider";
import { preloadProjectWorkspace } from "@/features/project/preload-project-workspace";
import { Markdown } from "@/rich-content/Markdown";
import {
  type StagedUploadItem,
  startStagedOnboardingImports,
  WelcomeUploadCard,
} from "./WelcomeUploadCard";
import {
  answersToOnboardingAnswers,
  clearWelcomeDraft,
  initialWelcomeState,
  isUnderwayAnswer,
  readWelcomeDraft,
  titleFromOnboardingIdea,
  WELCOME_OPEN_ASK,
  type WelcomeDraftState,
  writeWelcomeDraft,
} from "./welcome-state";

export function WelcomeView() {
  const accountId = useAccountId();
  const driver = useCommandDriver();
  const queryClient = useQueryClient();
  const router = useRouter();
  const threadActions = useThreadActions();
  const importCoordinator = useImportCoordinator();

  const [state, setState] = useState<WelcomeDraftState>(initialWelcomeState);
  const [restoredComposerDraft, setRestoredComposerDraft] = useState<{
    seq: number;
    draft: {
      doc: ReturnType<typeof plainComposerDoc>;
      revision: number;
      selection: { anchor: number; head: number };
    };
  } | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [stagedUploads, setStagedUploads] = useState<readonly StagedUploadItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    preloadProjectWorkspace();
  }, []);

  useEffect(() => {
    const restored = readWelcomeDraft(accountId);
    setState(restored);
    if (restored.ideaText) {
      setRestoredComposerDraft({
        seq: 1,
        draft: {
          doc: plainComposerDoc(restored.ideaText),
          revision: 0,
          selection: { anchor: 1, head: 1 },
        },
      });
    }
  }, [accountId]);

  const updateState = useCallback(
    (updater: (current: WelcomeDraftState) => WelcomeDraftState) => {
      setState((current) => {
        const next = updater(current);
        writeWelcomeDraft(accountId, next);
        return next;
      });
    },
    [accountId],
  );

  // Changing an earlier answer returns the writer to where they were, not through every later question
  const changingRef = useRef<{ index: number; returnTo: number; from: WelcomeDraftState } | null>(
    null,
  );

  const finishQuestions = useCallback(
    (current: WelcomeDraftState, draft: QuestionDraft, answers: readonly QuestionAnswer[]) => {
      const underway = isUnderwayAnswer(answers);
      const settledUploads =
        current.stage === "idea" && isUnderwayAnswer(current.answers) && underway;
      return {
        ...current,
        draft,
        answers,
        stage: underway && !settledUploads ? ("upload" as const) : ("idea" as const),
      };
    },
    [],
  );

  const handleDraftChange = useCallback(
    (nextDraft: QuestionDraft) => {
      const changing = changingRef.current;
      if (changing && nextDraft.step !== changing.index) {
        changingRef.current = null;
        if (nextDraft.step > changing.index) {
          if (changing.returnTo >= QUESTION_COUNT) {
            const answers = nextDraft.entries.map(entryAnswer);
            updateState(() =>
              finishQuestions(changing.from, { ...nextDraft, step: QUESTION_COUNT - 1 }, answers),
            );
            return;
          }
          updateState((current) => ({
            ...current,
            draft: { ...nextDraft, step: Math.max(nextDraft.step, changing.returnTo) },
          }));
          return;
        }
      }
      updateState((current) => ({ ...current, draft: nextDraft }));
    },
    [finishQuestions, updateState],
  );

  const handleAskAnswer = useCallback(
    (answer: AskAnswer, sent?: QuestionDraft) => {
      if (answer.kind !== "answers") return;
      const from = changingRef.current?.from;
      changingRef.current = null;
      setMinimized(false);
      updateState((current) =>
        finishQuestions(from ?? current, sent ?? current.draft, answer.answers),
      );
    },
    [finishQuestions, updateState],
  );

  const handleChangeAnswer = useCallback(
    (index: number) => {
      setMinimized(false);
      updateState((current) => {
        changingRef.current = {
          index,
          returnTo: current.stage === "questions" ? current.draft.step : QUESTION_COUNT,
          from: current,
        };
        return { ...current, stage: "questions", draft: { ...current.draft, step: index } };
      });
    },
    [updateState],
  );

  const handleUploadContinue = useCallback(() => {
    updateState((current) => ({ ...current, stage: "idea" }));
  }, [updateState]);

  const handleReopenUploads = useCallback(() => {
    updateState((current) => ({ ...current, stage: "upload" }));
  }, [updateState]);

  const handleAddUploads = useCallback((added: readonly StagedUploadItem[]) => {
    setStagedUploads((current) => [...current, ...added]);
  }, []);

  const handleRemoveUpload = useCallback((id: string) => {
    setStagedUploads((current) => current.filter((item) => item.id !== id));
  }, []);

  const handleIdeaSubmit = useCallback(
    async (envelope: ComposerSubmitEnvelope): Promise<boolean> => {
      if (submittingRef.current) return false;
      if (!driver) {
        notifyFailure({ key: "welcome-start", title: t`Couldn't create` });
        return false;
      }
      submittingRef.current = true;
      setSubmitting(true);

      const answers = state.answers ? answersToOnboardingAnswers(state.answers) : {};
      const idea = envelope.text.trim();
      const projectId = crypto.randomUUID();
      const title = titleFromOnboardingIdea(idea);
      const template = onboardingTemplateFor(answers.kindOfWork);
      const body: OnboardingCompleteBody = {
        id: projectId,
        title,
        userId: accountId,
        answers,
        idea: idea || null,
      };

      try {
        const record = await submitCommand(driver, {
          kind: ONBOARDING_COMPLETE_KIND,
          lanes: [projectLane(projectId)],
          body,
        });
        if (!record) {
          submittingRef.current = false;
          setSubmitting(false);
          notifyFailure({ key: "welcome-start", title: t`Couldn't create` });
          return false;
        }

        markOptimisticallyOnboarded(accountId);
        queryClient.setQueryData(projectQueryKeys.detail(projectId), pendingProject(body));
        clearWelcomeDraft(accountId);

        if (importCoordinator && stagedUploads.length > 0) {
          void startStagedOnboardingImports(importCoordinator, projectId, template, stagedUploads);
        }

        if (idea.length > 0) {
          const sent = sendProjectChat({
            accountId,
            projectId,
            text: envelope.text,
            blocks: envelope.blocks,
            references: envelope.references,
            submissionId: envelope.submissionId,
            draft: envelope.draft,
            activatedSkillSlugs: envelope.activatedSkillSlugs,
            agent: null,
            overrides: NO_OVERRIDES,
            workId: null,
            draftId: null,
            draftScope: { kind: "new-chat", id: projectId },
            threadActions,
            selectChat: (threadId) => {
              void router.navigate({
                to: "/spaces/$projectId/$",
                params: { projectId, _splat: `chats/${threadId}` },
                replace: true,
              });
            },
          });
          if (!sent) {
            void router.navigate({
              to: "/spaces/$projectId/$",
              params: { projectId, _splat: "chats" },
              replace: true,
            });
          }
        } else {
          void router.navigate({
            to: "/spaces/$projectId/$",
            params: { projectId, _splat: "chats" },
            replace: true,
          });
        }
        return true;
      } catch {
        submittingRef.current = false;
        setSubmitting(false);
        notifyFailure({ key: "welcome-start", title: t`Couldn't create` });
        return false;
      }
    },
    [
      accountId,
      driver,
      importCoordinator,
      queryClient,
      router,
      stagedUploads,
      state.answers,
      threadActions,
    ],
  );

  const underway = isUnderwayAnswer(state.answers);

  return (
    <div className="flex h-full flex-col bg-chrome text-foreground">
      <header className="flex h-[var(--band-height)] shrink-0 items-center justify-between gap-4 px-4 sm:px-6">
        <Link
          to="/"
          className="focus-ring flex items-center gap-1 rounded-md text-sm font-semibold tracking-tight"
        >
          <MeridianMark className="size-7" />
          Meridian
        </Link>
        <div className="max-w-48">
          <AccountMenu />
        </div>
      </header>
      <main className="min-h-0 flex-1 px-0 sm:px-2">
        <div className="page-sheet flex h-full min-h-0 flex-col overflow-hidden sm:rounded-t-xl">
          <ChatSurface
            title={t`Welcome to Meridian`}
            footer={
              state.stage === "idea" ? (
                <Composer
                  externalChange={restoredComposerDraft ?? undefined}
                  placeholder={t`A line or a page…`}
                  ariaLabel={t`Tell Meridian about your story`}
                  allowEmptySubmit
                  submitLabel={t`Start`}
                  submitDisabled={submitting}
                  busy={submitting}
                  onDraftChange={({ snapshot }) => {
                    const text = serializeComposerText(snapshot.doc);
                    updateState((current) =>
                      current.ideaText === text ? current : { ...current, ideaText: text },
                    );
                  }}
                  onSubmit={handleIdeaSubmit}
                />
              ) : undefined
            }
          >
            <WelcomeTranscript
              state={state}
              minimized={minimized}
              underway={underway}
              stagedUploads={stagedUploads}
              onDraftChange={handleDraftChange}
              onAskAnswer={handleAskAnswer}
              onMinimize={() => setMinimized(true)}
              onExpand={() => setMinimized(false)}
              onAddUploads={handleAddUploads}
              onRemoveUpload={handleRemoveUpload}
              onUploadContinue={handleUploadContinue}
              onReopenUploads={handleReopenUploads}
              onChangeAnswer={handleChangeAnswer}
            />
          </ChatSurface>
        </div>
      </main>
    </div>
  );
}

const QUESTION_COUNT = WELCOME_OPEN_ASK.ask.payload.questions.length;

function entryAnswer(entry: QuestionEntry): QuestionAnswer {
  if (entry.choice) return entry.choice;
  const words = entry.words.trim();
  return words ? { kind: "text", text: words } : { kind: "skipped" };
}

function WelcomeTranscript({
  state,
  minimized,
  underway,
  stagedUploads,
  onDraftChange,
  onAskAnswer,
  onMinimize,
  onExpand,
  onAddUploads,
  onRemoveUpload,
  onUploadContinue,
  onReopenUploads,
  onChangeAnswer,
}: {
  state: WelcomeDraftState;
  minimized: boolean;
  underway: boolean;
  stagedUploads: readonly StagedUploadItem[];
  onDraftChange: (draft: QuestionDraft) => void;
  onAskAnswer: (answer: AskAnswer, sent?: QuestionDraft) => void;
  onMinimize: () => void;
  onExpand: () => void;
  onAddUploads: (added: readonly StagedUploadItem[]) => void;
  onRemoveUpload: (id: string) => void;
  onUploadContinue: () => void;
  onReopenUploads: () => void;
  onChangeAnswer: (index: number) => void;
}) {
  const bottomInset = useChatSurfaceBottomInset();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
  }, [state.stage, stagedUploads.length]);

  const currentQuestion = WELCOME_OPEN_ASK.ask.payload.questions[state.draft.step]?.question ?? "";

  return (
    <div ref={scrollRef} className="app-scroll min-h-0 flex-1">
      <ChatColumn>
        <div
          className="flex flex-col gap-[var(--chat-space-turn)] pt-6"
          style={{ paddingBottom: bottomInset + 24 }}
        >
          <div data-assistant-turn="" data-turn-role="assistant">
            <Markdown streamId="welcome-intro">
              {t`Hi, I'm Meridian. A few quick questions so I know how to help, then we'll start on your story.`}
            </Markdown>
          </div>

          {state.stage === "questions" && state.draft.step > 0 ? (
            <AskReceiptView
              key={`answered-${state.draft.step}`}
              defaultOpen
              onChange={onChangeAnswer}
              receipt={{
                ask: {
                  ...WELCOME_OPEN_ASK.ask,
                  payload: {
                    questions: WELCOME_OPEN_ASK.ask.payload.questions.slice(0, state.draft.step),
                  },
                },
                resolution: {
                  kind: "answers",
                  answers: state.draft.entries.slice(0, state.draft.step).map(entryAnswer),
                },
                pending: false,
              }}
            />
          ) : null}

          {state.stage === "questions" ? (
            minimized ? (
              <AskBar
                variant="minimized"
                question={currentQuestion}
                position={state.draft.step + 1}
                count={WELCOME_OPEN_ASK.ask.payload.questions.length}
                onExpand={onExpand}
              />
            ) : (
              <AskTakeover
                open={WELCOME_OPEN_ASK}
                draft={state.draft}
                onDraftChange={onDraftChange}
                onAnswer={onAskAnswer}
                onSettle={() => {}}
                onMinimize={onMinimize}
                hideSkipAll
              />
            )
          ) : state.answers ? (
            <AskReceiptView
              defaultOpen
              onChange={onChangeAnswer}
              receipt={{
                ask: WELCOME_OPEN_ASK.ask,
                resolution: { kind: "answers", answers: [...state.answers] },
                pending: false,
              }}
            />
          ) : null}

          {state.stage === "upload" ? (
            <WelcomeUploadCard
              items={stagedUploads}
              onAddItems={onAddUploads}
              onRemoveItem={onRemoveUpload}
              onContinue={onUploadContinue}
            />
          ) : null}

          {state.stage === "idea" && underway ? (
            <div
              className="flex min-w-0 items-center gap-[var(--chat-space-inline)] text-sm"
              data-welcome-upload-receipt=""
            >
              <UploadCloud className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 text-muted-foreground">
                {stagedUploads.length > 0
                  ? plural(stagedUploads.length, {
                      one: "Bringing in # item",
                      other: "Bringing in # items",
                    })
                  : t`No files added`}
              </span>
              <Button type="button" variant="quiet" size="xs" onClick={onReopenUploads}>
                {stagedUploads.length > 0 ? t`Change` : t`Add files`}
              </Button>
            </div>
          ) : null}

          {state.stage === "idea" ? (
            <div data-assistant-turn="" data-turn-role="assistant">
              <Markdown streamId="welcome-open">{ONBOARDING_OPEN_PROMPT}</Markdown>
            </div>
          ) : null}
        </div>
      </ChatColumn>
    </div>
  );
}
