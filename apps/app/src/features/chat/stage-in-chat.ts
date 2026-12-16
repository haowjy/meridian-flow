import { FOLDED_SUMMARY_MAX_LENGTH } from "@meridian/contracts/protocol";
import type { MessageDoc, ReferenceNodeInput } from "@meridian/thread-client";
import type { JSONContent } from "@tiptap/core";
import { useCallback, useMemo } from "react";
import { useAccountId } from "@/client/account/account-context";
import {
  type ComposerFoldedAttrs,
  composerFoldedContent,
  composerReferenceContent,
} from "@/client/chat-submissions/composer-document";
import {
  type ComposerDraftScope,
  composerSessionDraft,
} from "@/client/chat-submissions/composer-drafts";
import { formatPreliminaryCheckTurn, type PreliminaryCheckParagraph } from "@/core/prose-check";
import { useOptionalChatNavigation } from "@/features/project/routing/chat-navigation";
import { useOptionalPlace, useOptionalShowingChat } from "@/features/project/side/SideView";
import { documentDisplayName } from "./document-display-name";

type FoldedMessageInput = {
  reference: ReferenceNodeInput;
  folded?: ComposerFoldedAttrs | null;
};

function clampFoldedSummary(summary: string): string {
  const trimmed = summary.trim();
  return trimmed.length > FOLDED_SUMMARY_MAX_LENGTH
    ? trimmed.slice(0, FOLDED_SUMMARY_MAX_LENGTH)
    : trimmed;
}

export function formatPassageFoldedText(docTitle: string, passage: string): string {
  const quoted = passage
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
  return `Passage from ${docTitle}:\n\n${quoted}`;
}

function buildFoldedMessageDoc({ reference, folded }: FoldedMessageInput): JSONContent {
  const content: JSONContent[] = [
    { type: "paragraph", content: [composerReferenceContent(reference)] },
  ];
  if (folded) {
    content.push({
      type: "paragraph",
      content: [
        composerFoldedContent({
          summary: clampFoldedSummary(folded.summary),
          text: folded.text,
        }),
      ],
    });
  }
  return { type: "doc", content };
}

/**
 * Stages a document reference and optional folded chip into the composer of the chat on screen
 * (open thread in either pane, else New chat on screen, else reveals a chat and stages into it).
 * Nothing is sent until the writer presses Enter in the chat composer.
 */
export function useStageInChat(projectId: string | null) {
  const accountId = useAccountId();
  const showingChat = useOptionalShowingChat();
  const place = useOptionalPlace();
  const chatNav = useOptionalChatNavigation();

  return useCallback(
    (input: FoldedMessageInput): boolean => {
      if (!projectId) return false;
      const doc = buildFoldedMessageDoc(input) as MessageDoc;
      const targetThreadId = typeof showingChat === "string" ? showingChat : null;
      const pane = place?.({ kind: "chat", chatId: targetThreadId }) ?? "main";
      if (pane === "main" && showingChat === undefined) {
        void chatNav?.openChatHome();
      }
      const scope: ComposerDraftScope = targetThreadId
        ? { kind: "chat", id: targetThreadId }
        : { kind: pane === "side" ? "side-new-chat" : "new-chat", id: projectId };
      return composerSessionDraft(accountId, scope).appendDoc(doc, { focus: true });
    },
    [accountId, chatNav, place, projectId, showingChat],
  );
}

/** Stages AI check findings as a collapsed preliminary-check turn in the chat composer. */
export function useStageFindings(
  projectId: string | null,
  documentId: string,
  holderUri: string | null,
) {
  const documentTitle = useMemo(
    () => (holderUri ? documentDisplayName(holderUri) : "this document"),
    [holderUri],
  );
  const stageInChat = useStageInChat(projectId);
  return useCallback(
    (paragraphs: readonly PreliminaryCheckParagraph[]) => {
      if (paragraphs.length === 0 || !holderUri) return;
      const folded = formatPreliminaryCheckTurn({ documentTitle, paragraphs });
      const reference: ReferenceNodeInput = {
        kind: "document",
        documentId,
        uri: holderUri,
        label: documentTitle,
      };
      stageInChat({ reference, folded });
    },
    [documentId, documentTitle, holderUri, stageInChat],
  );
}
