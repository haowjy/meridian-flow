import type { ReferenceNodeInput } from "@meridian/thread-client";
import type { JSONContent } from "@tiptap/core";
import { useCallback, useEffect, useRef } from "react";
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
import { useLastShownChat } from "@/client/project-shell/store";
import { useThreadActions } from "@/client/stores";
import { useOptionalChatNavigation } from "@/features/project/routing/chat-navigation";
import { useOptionalPlace, useOptionalShowingChat } from "@/features/project/side/SideView";
import { sendProjectChat } from "./send-project-chat";
import { newestPrimaryThread, useNewChatDefaults } from "./useNewChatDefaults";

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

export type SendToOpenChatResult = {
  threadId: string;
  created: boolean;
};

type SendAttempt =
  | { outcome: "sent"; result: SendToOpenChatResult }
  | { outcome: "loading" }
  | { outcome: "failed" };

type PendingSend = {
  input: SendToOpenChatInput;
  accountId: string;
  projectId: string;
  resolve: (result: SendToOpenChatResult | null) => void;
};

export function useSendToOpenChat(projectId: string | null) {
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  const threadActions = useThreadActions();
  const showingChat = useOptionalShowingChat();
  const lastShownChatId = useLastShownChat(accountId, projectId ?? "");
  const place = useOptionalPlace();
  const chatNav = useOptionalChatNavigation();
  const defaults = useNewChatDefaults(projectId);
  const pendingRef = useRef<PendingSend | null>(null);

  const trySend = useCallback(
    ({ envelope, titleHint }: SendToOpenChatInput): SendAttempt => {
      if (!projectId || accountSignal.aborted) return { outcome: "failed" };

      const revealChat = (threadId: string) => {
        if (place?.({ kind: "chat", chatId: threadId }) !== "side") {
          void chatNav?.openChat(threadId);
        }
      };

      const { threads, threadsError, scope, works, agents } = defaults;
      const isNewChatOnScreen = showingChat === null;
      const candidateId = isNewChatOnScreen
        ? null
        : ((typeof showingChat === "string" ? showingChat : null) ?? (lastShownChatId || null));
      const openThreadId = isNewChatOnScreen
        ? null
        : candidateId &&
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
          return { outcome: "failed" };
        }
        revealChat(openThreadId);
        return { outcome: "sent", result: { threadId: openThreadId, created: false } };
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
        return result
          ? { outcome: "sent", result: { threadId: result.threadId, created: true } }
          : { outcome: "failed" };
      }

      if (threadsError || works.isError) return { outcome: "failed" };
      if (threads === null || !defaults.worksReady) return { outcome: "loading" };
      if (agents.isError || defaults.unavailableChoice) return { outcome: "failed" };
      if (!defaults.agentsReady) return { outcome: "loading" };
      return { outcome: "failed" };
    },
    [
      accountId,
      accountSignal,
      chatNav,
      defaults,
      lastShownChatId,
      place,
      projectId,
      showingChat,
      threadActions,
    ],
  );

  useEffect(() => {
    const settlePending = () => {
      const pending = pendingRef.current;
      if (!pending) return;
      if (
        pending.accountId !== accountId ||
        pending.projectId !== projectId ||
        accountSignal.aborted
      ) {
        pendingRef.current = null;
        pending.resolve(null);
        return;
      }
      const attempt = trySend(pending.input);
      if (attempt.outcome === "loading") return;
      pendingRef.current = null;
      pending.resolve(attempt.outcome === "sent" ? attempt.result : null);
    };

    settlePending();
    accountSignal.addEventListener("abort", settlePending, { once: true });
    return () => {
      accountSignal.removeEventListener("abort", settlePending);
    };
  }, [accountId, accountSignal, projectId, trySend]);

  useEffect(() => {
    return () => {
      const pending = pendingRef.current;
      if (!pending) return;
      pendingRef.current = null;
      pending.resolve(null);
    };
  }, []);

  const sendToOpenChat = useCallback(
    (input: SendToOpenChatInput): Promise<SendToOpenChatResult | null> => {
      if (pendingRef.current) return Promise.resolve(null);
      const attempt = trySend(input);
      if (attempt.outcome === "sent") return Promise.resolve(attempt.result);
      if (attempt.outcome === "failed" || !projectId) return Promise.resolve(null);
      return new Promise<SendToOpenChatResult | null>((resolve) => {
        pendingRef.current = { input, accountId, projectId, resolve };
      });
    },
    [accountId, projectId, trySend],
  );

  return sendToOpenChat;
}
