import { t } from "@lingui/core/macro";
import type { ReferenceNodeInput } from "@meridian/thread-client";
import { useQueryClient } from "@tanstack/react-query";
import type { JSONContent } from "@tiptap/core";
import { useCallback } from "react";
import { useAccountEpochSignal, useAccountId } from "@/client/account/account-context";
import { isThreadAwaitingCreation } from "@/client/chat-submissions";
import {
  type ComposerFoldedAttrs,
  type ComposerSubmitEnvelope,
  composerDocHasContent,
  composerFoldedContent,
  composerReferenceContent,
  serializeComposerDraft,
} from "@/client/chat-submissions/composer-document";
import { submitToThread } from "@/client/chat-submissions/owner";
import { NO_SCOPE, readProjectScope, useLastShownChat } from "@/client/project-shell/store";
import { HINT_BACKED_QUERY } from "@/client/query/AppQueryProvider";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { agentCatalogQueryOptions } from "@/client/query/useAgentCatalog";
import { projectThreadsQueryOptions } from "@/client/query/useProjectThreads";
import { acquireWorksSnapshot } from "@/client/query/works-projection-acquisition";
import { useThreadActions } from "@/client/stores";
import { notifyFailure } from "@/components/app/failure-toast";
import { useOptionalChatNavigation } from "@/features/project/routing/chat-navigation";
import { useOptionalChatOnScreen, useOptionalPlace } from "@/features/project/side/SideView";
import { sendProjectChat } from "./send-project-chat";
import {
  newestPrimaryThread,
  resolveNewChatDefaults,
  useNewChatDefaults,
} from "./useNewChatDefaults";

export type FoldedMessageInput = {
  noteDoc?: JSONContent | null;
  reference: ReferenceNodeInput;
  folded: ComposerFoldedAttrs;
};

export function formatPassageFoldedText(docTitle: string, passage: string): string {
  const quoted = passage
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
  return `Passage from ${docTitle}:\n\n${quoted}`;
}

export function buildFoldedMessageDoc({
  noteDoc,
  reference,
  folded,
}: FoldedMessageInput): JSONContent {
  const content: JSONContent[] = [];
  if (noteDoc && composerDocHasContent(noteDoc) && Array.isArray(noteDoc.content)) {
    content.push(...noteDoc.content);
  }
  content.push(
    { type: "paragraph", content: [composerReferenceContent(reference)] },
    { type: "paragraph", content: [composerFoldedContent(folded)] },
  );
  return { type: "doc", content };
}

export function buildFoldedMessageEnvelope(input: FoldedMessageInput): ComposerSubmitEnvelope {
  return serializeComposerDraft(buildFoldedMessageDoc(input));
}

export type SendToOpenChatInput = {
  envelope: ComposerSubmitEnvelope;
  titleHint: string;
};

export type SendToOpenChatResult =
  | { threadId: string; created: boolean; pending?: false }
  | { threadId: null; created: false; pending: true };

export function useSendToOpenChat(projectId: string | null) {
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  const queryClient = useQueryClient();
  const threadActions = useThreadActions();
  const chatOnScreen = useOptionalChatOnScreen();
  const lastShownChatId = useLastShownChat(accountId, projectId ?? "");
  const place = useOptionalPlace();
  const chatNav = useOptionalChatNavigation();
  const defaults = useNewChatDefaults(projectId);

  const sendToOpenChat = useCallback(
    ({ envelope, titleHint }: SendToOpenChatInput): SendToOpenChatResult | null => {
      if (!projectId) return null;

      const revealChat = (threadId: string) => {
        if (place?.({ kind: "chat", chatId: threadId }) !== "side") {
          void chatNav?.openChat(threadId);
        }
      };

      const { threads, threadsError, scope, works, agents, composerSetup, shell } = defaults;
      const candidateId = chatOnScreen ?? (lastShownChatId || null);
      const openThreadId =
        candidateId &&
        (threads === null ||
          threads.some((thread) => thread.id === candidateId) ||
          isThreadAwaitingCreation(accountId, candidateId))
          ? candidateId
          : (newestPrimaryThread(threads, scope.workId)?.id ?? null);

      if (openThreadId) {
        if (
          !submitToThread(accountId, openThreadId, envelope, {
            projectId,
            actions: threadActions,
          })
        ) {
          return null;
        }
        revealChat(openThreadId);
        return { threadId: openThreadId, created: false };
      }

      if (defaults.ready && defaults.context && threads !== null) {
        const result = sendProjectChat({
          accountId,
          projectId,
          text: envelope.text,
          titleHint,
          blocks: envelope.blocks,
          references: envelope.references,
          submissionId: envelope.submissionId,
          draft: envelope.draft,
          activatedSkillSlugs: envelope.activatedSkillSlugs,
          agent: defaults.context.agent,
          overrides: defaults.context.overrides,
          workId: defaults.context.workId,
          workAiWriteMode: defaults.context.workAiWriteMode,
          workDraftId: defaults.context.workDraftId,
          draftScope: { kind: "new-chat", id: projectId },
          threadActions,
          selectChat: revealChat,
        });
        return result ? { threadId: result.threadId, created: true } : null;
      }

      const anyFailed = works.isError || agents.isError || threadsError;
      if (anyFailed || defaults.unavailableChoice) {
        return null;
      }

      // Lists are still loading: wait for the in-flight queries and deliver without flashing
      // a false failure, surviving popover/bubble unmount.
      void (async () => {
        try {
          const [resolvedThreads, resolvedWorks, resolvedAgentCatalog] = await Promise.all([
            queryClient.ensureQueryData(projectThreadsQueryOptions(projectId)),
            queryClient.ensureQueryData({
              queryKey: projectQueryKeys.works(projectId),
              queryFn: () => acquireWorksSnapshot(queryClient, projectId),
              ...HINT_BACKED_QUERY,
            }),
            queryClient.ensureQueryData(
              agentCatalogQueryOptions(accountId, accountSignal, projectId),
            ),
          ]);
          if (accountSignal.aborted) return;

          const storedScope = readProjectScope(accountId, projectId);
          const knownScope =
            storedScope !== NO_SCOPE && resolvedWorks.works.some((work) => work.id === storedScope);
          const resolvedWorkId = knownScope ? storedScope : resolvedWorks.noWork.id;

          const existingThreadId = newestPrimaryThread(resolvedThreads, resolvedWorkId)?.id ?? null;
          if (existingThreadId) {
            if (
              submitToThread(accountId, existingThreadId, envelope, {
                projectId,
                actions: threadActions,
              })
            ) {
              revealChat(existingThreadId);
            } else {
              notifyFailure({ key: "send-to-open-chat", title: t`Couldn't send message` });
            }
            return;
          }

          const resolved = resolveNewChatDefaults({
            threads: resolvedThreads,
            agents: resolvedAgentCatalog.agents,
            agentsStatus: resolvedAgentCatalog.agents.length === 0 ? "empty" : "ready",
            worksSnapshot: resolvedWorks,
            worksStatus: resolvedWorks.works.length === 0 ? "empty" : "ready",
            scopeWorkId: resolvedWorkId,
            composerSetup,
            shell,
          });
          if (!resolved.ready || !resolved.context) {
            notifyFailure({ key: "send-to-open-chat", title: t`Couldn't send message` });
            return;
          }
          const created = sendProjectChat({
            accountId,
            projectId,
            text: envelope.text,
            titleHint,
            blocks: envelope.blocks,
            references: envelope.references,
            submissionId: envelope.submissionId,
            draft: envelope.draft,
            activatedSkillSlugs: envelope.activatedSkillSlugs,
            agent: resolved.context.agent,
            overrides: resolved.context.overrides,
            workId: resolved.context.workId,
            workAiWriteMode: resolved.context.workAiWriteMode,
            workDraftId: resolved.context.workDraftId,
            draftScope: { kind: "new-chat", id: projectId },
            threadActions,
            selectChat: revealChat,
          });
          if (!created) {
            notifyFailure({ key: "send-to-open-chat", title: t`Couldn't send message` });
          }
        } catch {
          if (!accountSignal.aborted) {
            notifyFailure({ key: "send-to-open-chat", title: t`Couldn't send message` });
          }
        }
      })();

      return { threadId: null, created: false, pending: true };
    },
    [
      accountId,
      accountSignal,
      chatNav,
      chatOnScreen,
      defaults,
      lastShownChatId,
      place,
      projectId,
      queryClient,
      threadActions,
    ],
  );

  return sendToOpenChat;
}
