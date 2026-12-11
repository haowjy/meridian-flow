import { type Turn, userMessageBlocksFromTurn } from "@meridian/contracts/protocol";
import { readCompactionFacts } from "@meridian/contracts/threads";
import {
  type ChatReferenceScope,
  chatReferenceResolver,
  composerDocFromHandedBack,
  projectWriterText,
} from "@meridian/thread-client";
import { type RefObject, useEffect, useMemo, useSyncExternalStore } from "react";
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
  scope: ChatReferenceScope | null;
  composer: RefObject<ComposerHandle | null>;
}): MessageEditSession {
  const { threadId, accountId, turns, historySettled, scope, composer } = input;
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
      const preview = oneLinePreview(
        turnsToLoad.map((item) => projectWriterText(item).text).join(" "),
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
          ownedUploads: [],
          doc,
        },
      );
      requestAnimationFrame(() => composer.current?.focus("end"));
    },
  );

  const startEditCompaction = useCommittedEvent((turnId: string) => {
    const turn = turns.find((candidate) => candidate.id === turnId);
    if (turn?.role !== "compaction") return;
    const instructions = readCompactionFacts(turn).instructions;
    const commandText = instructions ? `/compact ${instructions}` : "/compact ";
    const doc = plainComposerDoc(commandText);
    const end = composerDocEnd(doc);
    const preview = instructions ? oneLinePreview(instructions) : "";
    draft.startEdit(
      { kind: "compaction", turnId: turn.id, preview },
      {
        revision: 0,
        selection: { anchor: end, head: end },
        ownedUploads: [],
        doc,
      },
    );
    requestAnimationFrame(() => composer.current?.focus("end"));
  });

  const cancelEdit = useCommittedEvent(() => {
    if (!draft.editSession) return;
    draft.exitEdit();
    requestAnimationFrame(() => composer.current?.focus());
  });

  const finishEdit = useCommittedEvent(() => {
    draft.exitEdit();
  });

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
