import { questionAnswerSchema, type ThreadAsk } from "@meridian/contracts/threads";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { browserRecord, isRecord } from "@/client/storage/browser-record";
import { useOpenAsk, useThreadStore } from "@/client/stores";
import type { ComposerHandle } from "@/features/chat/composer";
import { AskBar, AskTakeover, type QuestionDraft } from "./AskTakeover";
import { useAnswerAsk } from "./useAnswerAsk";

type HeldDraft = QuestionDraft & { askId: string | null };

const NONE: HeldDraft = { askId: null, step: 0, entries: [] };

export type AskTakeoverSlots = {
  open: boolean;
  takeover: ReactNode | null;
  askStrip: ReactNode | null;
  holdOff: () => void;
};

type AskMode = "expanded" | "minimized" | "typing";

export function useAskTakeover(
  accountId: string,
  threadId: string,
  composer: RefObject<ComposerHandle | null>,
): AskTakeoverSlots {
  const open = useOpenAsk(threadId);
  const commands = useAnswerAsk(threadId);
  const openId = open?.ask.id ?? null;
  const [modeState, setModeState] = useState<{ askId: string | null; mode: AskMode }>({
    askId: null,
    mode: "expanded",
  });
  const shouldHoldOff = Boolean(
    openId !== null && composer.current?.hasContent() && isTypingInComposer(),
  );
  const mode: AskMode =
    modeState.askId === openId ? modeState.mode : shouldHoldOff ? "typing" : "expanded";
  useEffect(() => {
    if (openId === null || modeState.askId === openId) return;
    setModeState({ askId: openId, mode });
  }, [openId, modeState.askId, mode]);
  const setMode = useCallback(
    (next: AskMode) => setModeState({ askId: openId, mode: next }),
    [openId],
  );
  const holdOff = useCallback(() => {
    if (openId !== null) setModeState({ askId: openId, mode: "typing" });
  }, [openId]);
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

  if (!open) return { open: false, takeover: null, askStrip: null, holdOff };
  const questions = open.ask.payload.questions;
  const draft =
    held.askId === open.ask.id && held.entries.length === questions.length
      ? held
      : seedDraft(open.ask);
  const currentQuestion = questions[draft.step].question;
  const position = draft.step + 1;
  const count = questions.length;
  const hasError =
    open.attempt?.state === "failed" ||
    open.attempt?.state === "unsettled" ||
    refusedAsk === open.ask.id;

  if (mode === "typing") {
    return {
      open: true,
      takeover: null,
      askStrip: (
        <AskBar
          variant="strip"
          question={currentQuestion}
          position={position}
          count={count}
          hasError={hasError}
          onExpand={() => setMode("expanded")}
        />
      ),
      holdOff,
    };
  }

  if (mode === "minimized") {
    return {
      open: true,
      takeover: (
        <AskBar
          variant="minimized"
          question={currentQuestion}
          position={position}
          count={count}
          hasError={hasError}
          onExpand={() => setMode("expanded")}
        />
      ),
      askStrip: null,
      holdOff,
    };
  }

  return {
    open: true,
    takeover: (
      <AskTakeover
        open={open}
        draft={draft}
        refused={refusedAsk === open.ask.id}
        onDraftChange={(next) => {
          setRefusedAsk(null);
          write({ askId: open.ask.id, ...next });
        }}
        onSettle={() => commands.settle(open.ask.id)}
        onMinimize={() => setMode("minimized")}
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
    askStrip: null,
    holdOff,
  };
}

function isTypingInComposer(): boolean {
  return (
    typeof document !== "undefined" && Boolean(document.activeElement?.closest("[data-composer]"))
  );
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
      const saved =
        (kept?.kind === "text" && kept.text === words) ||
        (kept?.kind === "options" && kept.text === words);
      return words && !saved ? [words] : [];
    })
    .join("\n");
}
