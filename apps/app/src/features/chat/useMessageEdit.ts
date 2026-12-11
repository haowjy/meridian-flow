import { type Turn, userMessageBlocksFromTurn } from "@meridian/contracts/protocol";
import { readCompactionFacts } from "@meridian/contracts/threads";
import {
  type ChatReferenceScope,
  chatReferenceResolver,
  composerDocFromHandedBack,
  projectWriterText,
} from "@meridian/thread-client";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  type ComposerDraftSnapshot,
  composerDocEnd,
  composerDocHasContent,
  plainComposerDoc,
} from "@/client/chat-submissions/composer-document";
import { composerSessionDraft } from "@/client/chat-submissions/composer-drafts";
import { useThreadStore } from "@/client/stores";
import type { ComposerHandle } from "@/features/chat/composer";
import { useCommittedEvent } from "./useCommittedEvent";

export type EditTarget =
  | { kind: "message"; turnId: string; preview: string }
  | { kind: "compaction"; turnId: string; preview: string };

export type MessageEditSession = {
  target: EditTarget | null;
  startEditMessage: (turnId: string, preloadTurnIds?: readonly string[]) => void;
  resumeEditMessage: (turnId: string) => void;
  startEditCompaction: (turnId: string) => void;
  cancelEdit: () => void;
  finishEdit: (minRevision?: number) => void;
};

function oneLinePreview(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function useMessageEdit(input: {
  threadId: string;
  accountId: string;
  turns: readonly Turn[];
  scope: ChatReferenceScope | null;
  composer: RefObject<ComposerHandle | null>;
}): MessageEditSession {
  const { threadId, accountId, turns, scope, composer } = input;
  const draft = useMemo(
    () => composerSessionDraft(accountId, { kind: "chat", id: threadId }),
    [accountId, threadId],
  );
  const readTurns = useThreadStore((state) => state.turns);
  const [active, setActive] = useState<{ threadId: string; target: EditTarget } | null>(null);
  const stashedRef = useRef<{ threadId: string; draft: ComposerDraftSnapshot | null } | null>(null);

  const target = active?.threadId === threadId ? active.target : null;

  const captureStashIfIdle = () => {
    if (stashedRef.current?.threadId === threadId) return;
    const current = composer.current?.hasContent()
      ? composer.current.snapshot()
      : draft.initialDraft;
    const held = current && composerDocHasContent(current.doc) ? current : null;
    stashedRef.current = { threadId, draft: held };
  };

  const startEditMessage = useCommittedEvent(
    (turnId: string, preloadTurnIds?: readonly string[]) => {
      const turn = turns.find((candidate) => candidate.id === turnId);
      if (turn?.role !== "user") return;
      captureStashIfIdle();
      const resolve = scope ? chatReferenceResolver(scope) : () => null;
      const batch =
        preloadTurnIds && preloadTurnIds.length > 0
          ? preloadTurnIds
              .map((id) => turns.find((candidate) => candidate.id === id))
              .filter((candidate): candidate is Turn => candidate?.role === "user")
          : [turn];
      const turnsToLoad = batch.length > 0 ? batch : [turn];
      const doc = composerDocFromHandedBack(
        turnsToLoad.map((item) => ({
          userTurnId: item.id,
          blocks: userMessageBlocksFromTurn(item.blocks),
        })),
        resolve,
      ) as ComposerDraftSnapshot["doc"];
      const end = composerDocEnd(doc);
      draft.replaceDraft({
        revision: 0,
        selection: { anchor: end, head: end },
        ownedUploads: [],
        doc,
      });
      const preview = oneLinePreview(
        turnsToLoad.map((item) => projectWriterText(item).text).join(" "),
      );
      setActive({ threadId, target: { kind: "message", turnId: turn.id, preview } });
      requestAnimationFrame(() => composer.current?.focus());
    },
  );

  const resumeEditMessage = useCommittedEvent((turnId: string) => {
    const currentTurns = readTurns(threadId) ?? turns;
    const turn = currentTurns.find((candidate) => candidate.id === turnId);
    if (turn?.role !== "user") return;
    stashedRef.current = null;
    const preview = oneLinePreview(projectWriterText(turn).text);
    setActive({ threadId, target: { kind: "message", turnId: turn.id, preview } });
  });

  const startEditCompaction = useCommittedEvent((turnId: string) => {
    const turn = turns.find((candidate) => candidate.id === turnId);
    if (turn?.role !== "compaction") return;
    captureStashIfIdle();
    const instructions = readCompactionFacts(turn).instructions;
    const commandText = instructions ? `/compact ${instructions}` : "/compact ";
    const doc = plainComposerDoc(commandText);
    const end = composerDocEnd(doc);
    draft.replaceDraft({
      revision: 0,
      selection: { anchor: end, head: end },
      ownedUploads: [],
      doc,
    });
    const preview = instructions ? oneLinePreview(instructions) : "";
    setActive({ threadId, target: { kind: "compaction", turnId: turn.id, preview } });
    requestAnimationFrame(() => composer.current?.focus());
  });

  const cancelEdit = useCommittedEvent(() => {
    if (active?.threadId !== threadId) return;
    const stashed = stashedRef.current?.threadId === threadId ? stashedRef.current.draft : null;
    stashedRef.current = null;
    setActive(null);
    draft.replaceDraft(stashed);
    requestAnimationFrame(() => composer.current?.focus());
  });

  const finishEdit = useCommittedEvent((minRevision?: number) => {
    const stashed = stashedRef.current?.threadId === threadId ? stashedRef.current.draft : null;
    stashedRef.current = null;
    setActive(null);
    if (stashed) {
      draft.replaceDraft(stashed, minRevision);
    }
  });

  // Exit edit mode and restore the stashed draft if the target turn leaves the active branch.
  useEffect(() => {
    if (!target) return;
    if (turns.some((turn) => turn.id === target.turnId)) return;
    const stashed = stashedRef.current?.threadId === threadId ? stashedRef.current.draft : null;
    stashedRef.current = null;
    setActive(null);
    draft.replaceDraft(stashed);
  }, [draft, target, threadId, turns]);

  // Restore any stashed draft if the writer leaves this chat while editing.
  useEffect(() => {
    return () => {
      if (stashedRef.current?.threadId !== threadId) return;
      const stashed = stashedRef.current.draft;
      stashedRef.current = null;
      draft.replaceDraft(stashed);
    };
  }, [draft, threadId]);

  return {
    target,
    startEditMessage,
    resumeEditMessage,
    startEditCompaction,
    cancelEdit,
    finishEdit,
  };
}
