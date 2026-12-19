import { plural, t } from "@lingui/core/macro";
import {
  ONBOARDING_OPEN_PROMPT,
  ONBOARDING_QUESTIONS,
  onboardingTemplateFor,
  titleFromOnboardingIdea,
} from "@meridian/contracts/protocol";
import { NO_OVERRIDES, type QuestionAnswer } from "@meridian/contracts/threads";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { UploadCloud } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import {
  type ComposerSubmitEnvelope,
  plainComposerDoc,
  serializeComposerText,
} from "@/client/chat-submissions/composer-document";
import { retireChatSubmission } from "@/client/chat-submissions/index";
import { retryChatSubmission } from "@/client/chat-submissions/owner";
import { useCommandDriver } from "@/client/commands/driver-context";
import { submitCommand } from "@/client/commands/submit";
import {
  clearOnboardingHandoff,
  ONBOARDING_COMPLETE_KIND,
  type OnboardingCompleteBody,
  pendingProject,
  projectLane,
  registerOnboardingHandoff,
} from "@/client/query/project-commands";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { useThreadActions } from "@/client/stores";
import { MeridianMark } from "@/components/app/MeridianMark";
import { Button } from "@/components/ui/button";
import { AccountMenu } from "@/features/account/AccountMenu";
import { AskAnswersView } from "@/features/chat/ask/AskReceipt";
import {
  AskQuestionCard,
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
  answersFromEntries,
  beginEditingQuestion,
  clearWelcomeDraft,
  commitQuestionStep,
  completeQuestions,
  completeUploadStep,
  entriesToOnboardingAnswers,
  initialWelcomeState,
  isUnderwayEntries,
  readWelcomeDraft,
  reopenUploadStep,
  updateQuestionDraft,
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

  const handleDraftChange = useCallback(
    (nextDraft: QuestionDraft) => {
      updateState((current) => updateQuestionDraft(current, nextDraft));
    },
    [updateState],
  );

  const handleStepCommit = useCallback(
    (step: number, _answer: QuestionAnswer, nextEntries: readonly QuestionEntry[]) => {
      updateState((current) => commitQuestionStep(current, step, nextEntries));
    },
    [updateState],
  );

  const handleQuestionsComplete = useCallback(
    (_answers: readonly QuestionAnswer[], sent: QuestionDraft) => {
      updateState((current) => completeQuestions(current, sent.entries));
    },
    [updateState],
  );

  const handleChangeAnswer = useCallback(
    (index: number) => {
      updateState((current) => beginEditingQuestion(current, index));
    },
    [updateState],
  );

  const handleUploadContinue = useCallback(() => {
    updateState(completeUploadStep);
  }, [updateState]);

  const handleReopenUploads = useCallback(() => {
    updateState(reopenUploadStep);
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
        return false;
      }
      submittingRef.current = true;
      setSubmitting(true);

      const answers = entriesToOnboardingAnswers(state.entries, state.progress);
      const idea = envelope.text.trim();
      const projectId = crypto.randomUUID();
      const title = titleFromOnboardingIdea(idea);
      const template = onboardingTemplateFor(answers.kindOfWork);
      const uploadsSnapshot = [...stagedUploads];
      const body: OnboardingCompleteBody = {
        id: projectId,
        title,
        userId: accountId,
        answers,
        idea: idea || null,
      };

      const sent =
        idea.length > 0
          ? sendProjectChat({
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
            })
          : null;

      if (idea.length > 0 && !sent) {
        submittingRef.current = false;
        setSubmitting(false);
        return false;
      }

      registerOnboardingHandoff(projectId, {
        onSettled: () => {
          if (importCoordinator && uploadsSnapshot.length > 0) {
            startStagedOnboardingImports(importCoordinator, projectId, template, uploadsSnapshot);
          }
          if (sent) {
            retryChatSubmission(accountId, sent.threadId, envelope.submissionId);
          }
        },
        onDiscard: () => {
          if (sent) {
            retireChatSubmission(accountId, envelope.submissionId);
          }
        },
      });

      try {
        const record = await submitCommand(driver, {
          kind: ONBOARDING_COMPLETE_KIND,
          lanes: [projectLane(projectId)],
          body,
        });
        if (!record) {
          clearOnboardingHandoff(projectId);
          if (sent) retireChatSubmission(accountId, envelope.submissionId);
          submittingRef.current = false;
          setSubmitting(false);
          return false;
        }

        queryClient.setQueryData(projectQueryKeys.detail(projectId), pendingProject(body));
        clearWelcomeDraft(accountId);

        void router.navigate({
          to: "/spaces/$space/$",
          params: {
            space: projectId,
            _splat: sent ? `chats/${sent.threadId}` : "chats",
          },
          replace: true,
        });
        return true;
      } catch {
        clearOnboardingHandoff(projectId);
        if (sent) retireChatSubmission(accountId, envelope.submissionId);
        submittingRef.current = false;
        setSubmitting(false);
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
      state.entries,
      state.progress,
      threadActions,
    ],
  );

  const underway = isUnderwayEntries(state.entries, state.progress);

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
              <Composer
                externalChange={restoredComposerDraft ?? undefined}
                placeholder={t`A line or a page…`}
                ariaLabel={t`Tell Meridian about your story`}
                allowEmptySubmit
                submitLabel={t`Start`}
                submitDisabled={submitting || state.stage !== "idea" || state.editing !== null}
                busy={submitting}
                takeover={
                  state.editing !== null ? (
                    <AskQuestionCard
                      questions={ONBOARDING_QUESTIONS}
                      draft={{ step: state.editing, entries: state.entries }}
                      onDraftChange={handleDraftChange}
                      onStepCommit={handleStepCommit}
                      onComplete={handleQuestionsComplete}
                      hideSkipAll
                    />
                  ) : state.stage === "upload" ? (
                    <WelcomeUploadCard
                      items={stagedUploads}
                      onAddItems={handleAddUploads}
                      onRemoveItem={handleRemoveUpload}
                      onContinue={handleUploadContinue}
                    />
                  ) : undefined
                }
                onDraftChange={({ snapshot }) => {
                  const text = serializeComposerText(snapshot.doc);
                  updateState((current) =>
                    current.ideaText === text ? current : { ...current, ideaText: text },
                  );
                }}
                onSubmit={handleIdeaSubmit}
              />
            }
          >
            <WelcomeTranscript
              state={state}
              underway={underway}
              stagedUploads={stagedUploads}
              onReopenUploads={handleReopenUploads}
              onChangeAnswer={handleChangeAnswer}
            />
          </ChatSurface>
        </div>
      </main>
    </div>
  );
}

function WelcomeTranscript({
  state,
  underway,
  stagedUploads,
  onReopenUploads,
  onChangeAnswer,
}: {
  state: WelcomeDraftState;
  underway: boolean;
  stagedUploads: readonly StagedUploadItem[];
  onReopenUploads: () => void;
  onChangeAnswer: (index: number) => void;
}) {
  const bottomInset = useChatSurfaceBottomInset();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
  }, [state.stage, state.progress, state.editing, stagedUploads.length]);

  const showUploadReceipt = state.stage === "idea" && (underway || stagedUploads.length > 0);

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

          {state.progress > 0 ? (
            <AskAnswersView
              key={`answered-${state.progress}`}
              questions={ONBOARDING_QUESTIONS.slice(0, state.progress)}
              answers={answersFromEntries(state.entries, state.progress)}
              defaultOpen
              onChange={onChangeAnswer}
            />
          ) : null}

          {showUploadReceipt ? (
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
