import { questionAnswerSchema, type ThreadAsk } from "@meridian/contracts/threads";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { browserRecord, isRecord } from "@/client/storage/browser-record";
import { useOpenAsk, useThreadStore } from "@/client/stores";
import type { ComposerHandle } from "@/features/chat/composer";
import { AskTakeover, type QuestionDraft } from "./AskTakeover";
import { useAnswerAsk } from "./useAnswerAsk";

type HeldDraft = QuestionDraft & { askId: string | null };

const NONE: HeldDraft = { askId: null, step: 0, entries: [] };

export type InlineAsk = { turnId: string; card: ReactNode };

export function useAskTakeover(
  accountId: string,
  threadId: string,
  composer: RefObject<ComposerHandle | null>,
): InlineAsk | null {
  const open = useOpenAsk(threadId);
  const commands = useAnswerAsk(threadId);
  const openId = open?.ask.id ?? null;
  const [stored] = useState(() => heldRecord(accountId, threadId));
  const [held, setHeld] = useState<HeldDraft>(() => stored.read() ?? NONE);
  const heldRef = useRef(held);
  const write = useCallback(
    (next: HeldDraft) => {
      heldRef.current = next;
      setHeld(next);
      stored.write(next.askId === null ? undefined : next);
    },
    [stored],
  );
  const [refusedAsk, setRefusedAsk] = useState<string | null>(null);
  const tracked = useThreadStore((state) =>
    held.askId === null ? undefined : state.syncedByThread[threadId]?.asks.byId.get(held.askId),
  );
  useEffect(() => {
    const current = heldRef.current;
    const ended = tracked?.resolution != null;
    if (current.askId !== null && (ended || (openId !== null && openId !== current.askId))) {
      const words = unsettledWords(current, tracked);
      if (words) composer.current?.appendText(words);
      write(NONE);
    }
  }, [composer, openId, tracked, write]);

  if (!open) return null;
  const draft = held.askId === open.ask.id ? held : seedDraft(open.ask);
  return {
    turnId: open.ask.turnId,
    card: (
      <AskTakeover
        open={open}
        draft={draft}
        refused={refusedAsk === open.ask.id}
        onDraftChange={(next) => {
          setRefusedAsk(null);
          write({ askId: open.ask.id, ...next });
        }}
        onSettle={() => commands.settle(open.ask.id)}
        onAnswer={(answer, sent) => {
          setRefusedAsk(null);
          const askId = open.ask.id;
          if (sent) write({ askId, ...sent });
          void commands.answer(askId, answer).then((result) => {
            const current = heldRef.current;
            if (result.kind !== "invalid_answer") return;
            setRefusedAsk(askId);
            if (result.questionIndex !== undefined)
              write({ ...current, step: result.questionIndex });
          });
        }}
      />
    ),
  };
}

function heldRecord(accountId: string, threadId: string) {
  return browserRecord<HeldDraft>(
    "session",
    {
      key: `meridian:ask-draft:v1:${JSON.stringify([accountId, threadId])}`,
      version: 1,
      accountId,
    },
    (value) => {
      if (!isRecord(value) || typeof value.askId !== "string") return undefined;
      const { step, entries } = value;
      if (
        !Number.isInteger(step) ||
        !Array.isArray(entries) ||
        (step as number) < 0 ||
        (step as number) >= entries.length
      )
        return undefined;
      const parsed = entries.map((entry) => {
        if (!isRecord(entry) || typeof entry.words !== "string") return null;
        const choice = questionAnswerSchema.nullable().safeParse(entry.choice);
        return choice.success ? { choice: choice.data, words: entry.words } : null;
      });
      if (parsed.some((entry) => entry === null)) return undefined;
      return {
        askId: value.askId,
        step: step as number,
        entries: parsed as QuestionDraft["entries"],
      };
    },
  );
}

function seedDraft(ask: ThreadAsk): QuestionDraft {
  const entries = ask.payload.questions.map(() => ({ choice: null, words: "" }));
  return { step: 0, entries };
}

function unsettledWords(draft: QuestionDraft, ask: ThreadAsk | undefined): string {
  const outcome = ask?.resolution?.kind === "answers" ? ask.resolution.answers : [];
  return draft.entries
    .flatMap((entry, index) => {
      const words = entry.words.trim();
      const kept = outcome[index];
      return words && !(kept?.kind === "text" && kept.text === words) ? [words] : [];
    })
    .join("\n");
}
