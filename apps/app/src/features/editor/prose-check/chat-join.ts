import type { Editor } from "@tiptap/core";
import type { FlaggedSpan, ParagraphCheckResult } from "@/core/prose-check";
import type { PreliminaryCheckTurn } from "@/core/prose-check/preliminary-check-prompt";

export type FindingAskAiRequest = {
  editor: Editor;
  documentId: string;
  documentTitle: string;
  holderUri: string | null;
  blockId: string;
  paragraphNumber: number;
  paragraphPos: number;
  paragraphEndPos: number;
  anchorRect: DOMRect;
  result: ParagraphCheckResult;
  finding: FlaggedSpan | null;
  foldedTurn: PreliminaryCheckTurn;
};

export type SendFindingsRequest = {
  editor: Editor;
  documentId: string;
  documentTitle: string;
  holderUri: string | null;
  foldedTurn: PreliminaryCheckTurn;
};

export type ProseCheckChatJoin = {
  /**
   * Opens the right-click `Ask AI` composer anchored to the finding/paragraph
   * with `foldedTurn` pre-attached as a `composerFolded` chip.
   */
  openFindingAskAi: (request: FindingAskAiRequest) => void;
  /**
   * Sends the formatted `foldedTurn` + chapter `ReferenceOccurrence` straight
   * into the currently open chat via `sendToOpenChat`.
   */
  sendFindingsToOpenChat: (request: SendFindingsRequest) => void;
};

let registeredJoin: ProseCheckChatJoin | null = null;

/**
 * Single join point for `meld-chat-seam`. Once that lane merges, it registers
 * its `AskAiComposer` opener and `sendToOpenChat` sender here.
 */
export function registerProseCheckChatJoin(handlers: ProseCheckChatJoin): () => void {
  registeredJoin = handlers;
  return () => {
    if (registeredJoin === handlers) registeredJoin = null;
  };
}

export function openFindingAskAi(request: FindingAskAiRequest): void {
  if (registeredJoin) {
    registeredJoin.openFindingAskAi(request);
    return;
  }
  if (import.meta.env.DEV) {
    console.info("[prose-check] openFindingAskAi (awaiting meld-chat-seam)", request.foldedTurn);
  }
}

export function sendFindingsToOpenChat(request: SendFindingsRequest): void {
  if (registeredJoin) {
    registeredJoin.sendFindingsToOpenChat(request);
    return;
  }
  if (import.meta.env.DEV) {
    console.info(
      "[prose-check] sendFindingsToOpenChat (awaiting meld-chat-seam)",
      request.foldedTurn,
    );
  }
}
