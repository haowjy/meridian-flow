import { type Turn, userMessageBlocksFromTurn } from "@meridian/contracts/protocol";
import { readCompactionFacts } from "@meridian/contracts/threads";
import { composerDocFromHandedBack, projectWriterText } from "@meridian/thread-client";
import { type RefObject, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  type ComposerDraftSnapshot,
  composerDocEnd,
  plainComposerDoc,
} from "@/client/chat-submissions/composer-document";
import {
  composerSessionDraft,
  type EditTarget,
  oneLinePreview,
} from "@/client/chat-submissions/composer-drafts";
import { useThreadStore } from "@/client/stores";
import type { ComposerHandle } from "@/features/chat/composer";
import { useCommittedEvent } from "./useCommittedEvent";

export type { EditTarget };

export type MessageEditSession = {
  target: EditTarget | null;
  startEditMessage: (turnId: string, preloadTurnIds?: readonly string[]) => void;
  startEditCompaction: (turnId: string) => void;
  cancelEdit: () => void;
  finishEdit: () => void;
};

export function useMessageEdit(input: {
  threadId: string;
  accountId: string;
  turns: readonly Turn[];
  historySettled: boolean;
  composer: RefObject<ComposerHandle | null>;
}): MessageEditSession {
  const { threadId, accountId, turns, historySettled, composer } = input;
  const draft = useMemo(
    () => composerSessionDraft(accountId, { kind: "chat", id: threadId }),
    [accountId, threadId],
  );
  useSyncExternalStore(draft.subscribe, draft.getVersion, draft.getVersion);
  const findServerTurn = useThreadStore((state) => state.findServerTurn);
  const target = draft.editSession?.target ?? null;

  const startEditMessage = useCommittedEvent(
    (turnId: string, preloadTurnIds?: readonly string[]) => {
      const turn = turns.find((candidate) => candidate.id === turnId);
      if (turn?.role !== "user") return;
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
      ) as ComposerDraftSnapshot["doc"];
      const end = composerDocEnd(doc);
      const preview = oneLinePreview(
        turnsToLoad
          .map((item) => {
            const projected = projectWriterText(item);
            return (
              projected.text.trim() || projected.folded.map((folded) => folded.summary).join(" ")
            );
          })
          .join("\n\n"),
      );
      const batchTurnIds = turnsToLoad.length > 1 ? turnsToLoad.map((item) => item.id) : undefined;
      draft.startEdit(
        {
          kind: "message",
          turnId: turn.id,
          preview,
          ...(batchTurnIds ? { batchTurnIds } : {}),
        },
        {
          revision: 0,
          selection: { anchor: end, head: end },
          doc,
        },
      );
    },
  );

  const startEditCompaction = useCommittedEvent((turnId: string) => {
    const turn = turns.find((candidate) => candidate.id === turnId);
    if (turn?.role !== "compaction") return;
    const instructions = readCompactionFacts(turn).instructions;
    const doc = plainComposerDoc(instructions ?? "");
    const end = composerDocEnd(doc);
    const preview = instructions ? oneLinePreview(instructions) : "";
    draft.startEdit(
      { kind: "compaction", turnId: turn.id, preview },
      {
        revision: 0,
        selection: { anchor: end, head: end },
        doc,
      },
    );
  });

  const cancelEdit = useCommittedEvent(() => {
    if (!draft.editSession) return;
    draft.exitEdit();
  });

  const finishEdit = useCommittedEvent(() => {
    draft.exitEdit();
  });

  // However the inline edit closes (Cancel, Send, Escape, or involuntarily), its Composer
  // unmounts; if it held focus, focus would fall to <body>, so hand it to the bottom composer.
  const editOpen = target !== null;
  const wasOpen = useRef(editOpen);
  useEffect(() => {
    const closed = wasOpen.current && !editOpen;
    wasOpen.current = editOpen;
    if (!closed) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body) composer.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [composer, editOpen]);

  // Exit edit mode if the target turn leaves the active branch after history settles,
  // preserving any typed edit changes onto the normal draft.
  useEffect(() => {
    if (!historySettled || !target) return;
    if (findServerTurn(threadId, target.turnId)) return;
    draft.exitEdit({ preserveChanges: true });
  }, [draft, findServerTurn, historySettled, target, threadId, turns]);

  return {
    target,
    startEditMessage,
    startEditCompaction,
    cancelEdit,
    finishEdit,
  };
}
