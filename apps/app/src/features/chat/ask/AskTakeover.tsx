import { t } from "@lingui/core/macro";
import type { AskAnswer, QuestionAnswer, ThreadAsk } from "@meridian/contracts/threads";
import type { OpenAsk } from "@meridian/thread-client";
import { ArrowUp, ChevronDown, ChevronUp, MessageCircleQuestion } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { FailureCard } from "@/components/app/FailureCard";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

export type QuestionEntry = { choice: QuestionAnswer | null; words: string };

export type QuestionDraft = { step: number; entries: readonly QuestionEntry[] };

export type AskTakeoverProps = {
  open: OpenAsk;
  draft?: QuestionDraft;
  onDraftChange: (draft: QuestionDraft) => void;
  onAnswer: (answer: AskAnswer, sent?: QuestionDraft) => void;
  refused?: boolean;
  onSettle: () => void;
  onMinimize?: () => void;
  onReplyInChat?: () => void;
};

export function AskTakeover({
  open,
  draft,
  onDraftChange,
  onAnswer,
  refused,
  onSettle,
  onMinimize,
  onReplyInChat,
}: AskTakeoverProps) {
  const { ask, attempt } = open;
  if (attempt?.state === "unsettled") {
    return (
      <>
        <div className="mb-[var(--chat-space-inline)]">
          <FailureCard tone="error">
            <p className="min-w-0 flex-1">{t`Couldn't check how this question ended.`}</p>
            <Button type="button" size="xs" variant="outline" onClick={onSettle}>
              {t`Refresh`}
            </Button>
          </FailureCard>
        </div>
        <ClosedTakeover ask={ask} />
      </>
    );
  }
  const failed = attempt?.state === "failed" ? attempt : null;
  const failure = failed ? (
    <FailureCard tone="error">
      <p className="min-w-0 flex-1">{t`Couldn't send your answer.`}</p>
      <Button type="button" size="xs" variant="outline" onClick={() => onAnswer(failed.answer)}>
        {t`Retry`}
      </Button>
    </FailureCard>
  ) : null;
  return (
    <>
      {failure ? <div className="mb-[var(--chat-space-inline)]">{failure}</div> : null}
      {refused ? (
        <div className="mb-[var(--chat-space-inline)]">
          <FailureCard tone="error">
            <p className="min-w-0 flex-1">{t`This answer couldn't be used. Choose again.`}</p>
          </FailureCard>
        </div>
      ) : null}
      {draft ? (
        <QuestionTakeover
          key={ask.id}
          ask={ask}
          draft={draft}
          onDraftChange={onDraftChange}
          onAnswer={onAnswer}
          onMinimize={onMinimize}
          onReplyInChat={onReplyInChat}
        />
      ) : null}
    </>
  );
}

function TakeoverFrame({ labelledBy, children }: { labelledBy: string; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) focusControls(frame.current);
  }, []);
  return (
    <section
      ref={frame}
      aria-labelledby={labelledBy}
      data-ask-takeover=""
      className="flex flex-col gap-[var(--chat-space-block)] rounded-xl border border-border bg-card px-[var(--chat-card-pad-x)] py-[var(--chat-card-pad-y)]"
    >
      {children}
    </section>
  );
}

function focusControls(root: HTMLElement | null) {
  const active = document.activeElement;
  if (active && active !== document.body && !active.closest("[data-composer], [data-ask-takeover]"))
    return;
  const target =
    root?.querySelector<HTMLElement>("[aria-pressed=true]") ??
    root?.querySelector<HTMLElement>("[data-ask-place]");
  target?.focus({ preventScroll: true });
}

function ClosedTakeover({ ask }: { ask: ThreadAsk }) {
  const titleId = useId();
  return (
    <TakeoverFrame labelledBy={titleId}>
      <TakeoverTitle id={titleId}>
        {ask.payload.questions.map((item, index) => (
          <span key={index} className="block">
            {item.question}
          </span>
        ))}
      </TakeoverTitle>
    </TakeoverFrame>
  );
}

function TakeoverTitle({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="px-[var(--chat-space-inline)] text-prose font-medium text-pretty">
      {children}
    </h2>
  );
}

function QuestionTakeover({
  ask,
  draft,
  onDraftChange,
  onAnswer,
  onMinimize,
  onReplyInChat,
}: {
  ask: ThreadAsk;
  draft: QuestionDraft;
  onDraftChange: (draft: QuestionDraft) => void;
  onAnswer: (answer: AskAnswer, sent?: QuestionDraft) => void;
  onMinimize?: () => void;
  onReplyInChat?: () => void;
}) {
  const titleId = useId();
  const positionId = useId();
  const { questions } = ask.payload;
  const { step, entries } = draft;
  const { question, options } = questions[step];
  const entry = entries[step];
  const count = questions.length;
  const position = step + 1;
  const several = count > 1;
  const last = position === count;
  const choices = entries.map((held) => held.choice);
  const complete = choices.every((choice) => choice !== null);
  const send = (held: readonly QuestionEntry[]) =>
    onAnswer(
      { kind: "answers", answers: held.map((item) => item.choice as QuestionAnswer) },
      { step, entries: held },
    );
  const choose = (choice: QuestionAnswer) => {
    const next = entries.map((held, index) => (index === step ? { ...held, choice } : held));
    if (!several) return send(next);
    onDraftChange({ step: last ? step : step + 1, entries: next });
  };
  const type = (words: string) => {
    const typed = words.trim();
    const choice: QuestionAnswer | null = typed
      ? { kind: "text", text: typed }
      : entry.choice?.kind === "text"
        ? null
        : entry.choice;
    onDraftChange({
      step,
      entries: entries.map((held, index) => (index === step ? { choice, words } : held)),
    });
  };
  const forward = () => {
    if (entry.choice === null) return;
    if (!several || last) {
      if (complete) send(entries);
    } else onDraftChange({ step: step + 1, entries });
  };
  const picked = entry.choice?.kind === "option" ? entry.choice.label : null;
  const [otherStep, setOtherStep] = useState<number | null>(null);
  const otherOpen = otherStep === step || entry.words.length > 0 || entry.choice?.kind === "text";
  const otherInputRef = useRef<HTMLTextAreaElement>(null);
  const optionList = useRef<HTMLFieldSetElement>(null);
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    setOtherStep(null);
    focusControls(optionList.current?.closest<HTMLElement>("[data-ask-takeover]") ?? null);
  }, [step]);
  const openOther = () => {
    setOtherStep(step);
    requestAnimationFrame(() => otherInputRef.current?.focus());
  };
  const headerControls =
    onReplyInChat || onMinimize ? (
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {onReplyInChat ? (
          <Button type="button" variant="quiet" size="xs" onClick={onReplyInChat}>
            {t`Reply in chat`}
          </Button>
        ) : null}
        {onMinimize ? (
          <IconButton
            type="button"
            variant="quiet"
            size="xs"
            label={t`Minimize question`}
            onClick={onMinimize}
          >
            <ChevronDown className="size-3.5" />
          </IconButton>
        ) : null}
      </div>
    ) : null;
  return (
    <TakeoverFrame labelledBy={titleId}>
      {several ? (
        <>
          <div className="-mb-[var(--chat-space-inline)] flex items-center gap-[var(--chat-space-block)] pl-[var(--chat-space-inline)]">
            <p id={positionId} className="text-xs text-muted-foreground tabular-nums">
              {t`${position} of ${count}`}
            </p>
            {headerControls}
          </div>
          <TakeoverTitle id={titleId}>{question}</TakeoverTitle>
        </>
      ) : (
        <div className="flex items-start gap-[var(--chat-space-block)]">
          <div className="min-w-0 flex-1">
            <TakeoverTitle id={titleId}>{question}</TakeoverTitle>
          </div>
          {headerControls}
        </div>
      )}
      <fieldset
        ref={optionList}
        data-ask-place=""
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={several ? positionId : undefined}
        className="flex min-w-0 flex-col gap-[var(--chat-space-inline)] outline-none"
      >
        {options.map((option) => (
          <button
            key={option.label}
            type="button"
            aria-pressed={picked === option.label}
            onClick={() => {
              setOtherStep(null);
              choose({ kind: "option", label: option.label });
            }}
            className="focus-ring interactive flex w-full items-start gap-[var(--chat-space-block)] rounded-lg border border-border-subtle bg-background px-[var(--chat-space-block)] py-[var(--chat-space-inline)] text-left"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-foreground">{option.label}</span>
              {option.description ? (
                <span className="block text-xs text-muted-foreground">{option.description}</span>
              ) : null}
            </span>
            {option.recommended ? (
              <Chip kind="label" className="mt-0.5 shrink-0">
                {t`Recommended`}
              </Chip>
            ) : null}
          </button>
        ))}
        {otherOpen ? (
          <div
            className={cn(
              "flex items-end gap-[var(--chat-space-inline)] rounded-lg border border-border-subtle bg-background py-1 pl-[var(--chat-space-block)] focus-within:border-focus",
              several ? "pr-[var(--chat-space-block)]" : "pr-1",
            )}
          >
            <textarea
              ref={otherInputRef}
              aria-label={t`Your own answer`}
              placeholder={t`Type your own answer…`}
              rows={1}
              value={entry.words}
              onChange={(event) => type(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                if (entry.choice?.kind === "text") forward();
              }}
              className="field-sizing-content max-h-40 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-muted-foreground"
            />
            {several ? null : (
              <IconButton
                type="button"
                variant="default"
                size="sm"
                className="rounded-lg"
                label={t`Send answer`}
                disabled={entry.choice?.kind !== "text"}
                onClick={forward}
              >
                <ArrowUp />
              </IconButton>
            )}
          </div>
        ) : (
          <button
            type="button"
            aria-expanded={false}
            onClick={openOther}
            className="focus-ring interactive flex w-full items-center rounded-lg border border-border-subtle bg-background px-[var(--chat-space-block)] py-[var(--chat-space-inline)] text-left text-sm text-muted-foreground hover:text-foreground"
          >
            {t`Other…`}
          </button>
        )}
      </fieldset>
      <div className="flex flex-wrap items-center gap-x-[var(--chat-space-block)] gap-y-[var(--chat-space-inline)]">
        <Button
          type="button"
          variant="quiet"
          size="sm"
          aria-pressed={entry.choice?.kind === "skipped"}
          className={cn(entry.choice?.kind === "skipped" && "text-foreground")}
          onClick={() => choose({ kind: "skipped" })}
        >
          {t`Skip`}
        </Button>
        {several ? (
          <div className="ml-auto flex items-center gap-[var(--chat-space-inline)]">
            {step > 0 ? (
              <Button
                type="button"
                variant="quiet"
                size="sm"
                onClick={() => onDraftChange({ step: step - 1, entries })}
              >
                {t`Back`}
              </Button>
            ) : null}
            {last ? (
              <Button type="button" size="sm" disabled={!complete} onClick={forward}>
                {t`Send answers`}
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={entry.choice === null}
                onClick={forward}
              >
                {t`Next`}
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </TakeoverFrame>
  );
}

export function MinimizedAskBar({
  question,
  position,
  count,
  onExpand,
  onReplyInChat,
}: {
  question: string;
  position: number;
  count: number;
  onExpand: () => void;
  onReplyInChat: () => void;
}) {
  return (
    <section
      data-ask-takeover="minimized"
      aria-label={t`Minimized question`}
      className="flex items-center gap-[var(--chat-space-inline)] rounded-xl border border-border bg-card px-3 py-2 shadow-xs"
    >
      <MessageCircleQuestion className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <button
        type="button"
        onClick={onExpand}
        className="focus-ring flex min-w-0 flex-1 items-baseline gap-1.5 rounded-sm text-left"
      >
        {count > 1 ? (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {t`${position} of ${count}`}
          </span>
        ) : null}
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{question}</span>
      </button>
      <Button type="button" variant="quiet" size="xs" onClick={onReplyInChat}>
        {t`Reply in chat`}
      </Button>
      <IconButton
        type="button"
        variant="quiet"
        size="xs"
        label={t`Expand question`}
        onClick={onExpand}
      >
        <ChevronUp className="size-3.5" />
      </IconButton>
    </section>
  );
}

export function AskReturnStrip({
  question,
  position,
  count,
  onReturn,
}: {
  question: string;
  position: number;
  count: number;
  onReturn: () => void;
}) {
  return (
    <div
      data-ask-takeover="return-strip"
      className="flex items-center gap-[var(--chat-space-inline)] px-3 py-1.5"
    >
      <MessageCircleQuestion className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
        {count > 1 ? (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {t`${position} of ${count}`}
          </span>
        ) : null}
        <span className="min-w-0 truncate text-xs text-muted-foreground">{question}</span>
      </div>
      <Button type="button" variant="quiet" size="xs" onClick={onReturn}>
        {t`Back to question`}
      </Button>
    </div>
  );
}
