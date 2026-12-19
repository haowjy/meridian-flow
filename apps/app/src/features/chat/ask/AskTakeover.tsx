import { t } from "@lingui/core/macro";
import type { AskAnswer, AskOption, QuestionAnswer, ThreadAsk } from "@meridian/contracts/threads";
import type { OpenAsk } from "@meridian/thread-client";
import { ArrowUp, Check, MessageCircleQuestion } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { FailureCard } from "@/components/app/FailureCard";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { FoldToggle } from "@/components/ui/fold-toggle";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

export type QuestionEntry = { choice: QuestionAnswer | null; words: string };

export type QuestionDraft = { step: number; entries: readonly QuestionEntry[] };

export type AskTakeoverProps = {
  open: OpenAsk;
  draft: QuestionDraft;
  onDraftChange: (draft: QuestionDraft) => void;
  onAnswer: (answer: AskAnswer, sent?: QuestionDraft) => void;
  refused?: boolean;
  onSettle: () => void;
  onMinimize?: () => void;
};

export function AskTakeover({
  open,
  draft,
  onDraftChange,
  onAnswer,
  refused,
  onSettle,
  onMinimize,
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
      <AskQuestionCard
        key={ask.id}
        questions={ask.payload.questions}
        draft={draft}
        onDraftChange={onDraftChange}
        onComplete={(answers, sent) => onAnswer({ kind: "answers", answers: [...answers] }, sent)}
        onMinimize={onMinimize}
      />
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

export type AskQuestionItem = {
  readonly question: string;
  readonly options: readonly AskOption[];
  readonly multiSelect?: boolean;
};

export type AskQuestionCardProps = {
  questions: readonly AskQuestionItem[];
  draft: QuestionDraft;
  onDraftChange: (draft: QuestionDraft) => void;
  onStepCommit?: (
    step: number,
    answer: QuestionAnswer,
    nextEntries: readonly QuestionEntry[],
  ) => void;
  onComplete: (answers: readonly QuestionAnswer[], sent: QuestionDraft) => void;
  onMinimize?: () => void;
  hideSkipAll?: boolean;
};

export function AskQuestionCard({
  questions,
  draft,
  onDraftChange,
  onStepCommit,
  onComplete,
  onMinimize,
  hideSkipAll = false,
}: AskQuestionCardProps) {
  const titleId = useId();
  const positionId = useId();
  const { step, entries } = draft;
  const { question, options, multiSelect } = questions[step];
  const multi = Boolean(multiSelect);
  const entry = entries[step];
  const count = questions.length;
  const position = step + 1;
  const several = count > 1;
  const last = position === count;
  const choices = entries.map((held) => held.choice);
  const complete = choices.every((choice) => choice !== null);
  const selectedLabels =
    entry.choice?.kind === "options"
      ? entry.choice.labels
      : entry.choice?.kind === "option"
        ? [entry.choice.label]
        : [];
  const multiChoice = (labels: readonly string[], words: string): QuestionAnswer | null => {
    const typed = words.trim();
    if (labels.length > 0) {
      return typed
        ? { kind: "options", labels: [...labels], text: typed }
        : { kind: "options", labels: [...labels] };
    }
    return typed ? { kind: "text", text: typed } : null;
  };
  const send = (held: readonly QuestionEntry[]) =>
    onComplete(
      held.map((item) => item.choice as QuestionAnswer),
      { step, entries: held },
    );
  const choose = (choice: QuestionAnswer) => {
    const next = entries.map((held, index) => (index === step ? { ...held, choice } : held));
    if (onStepCommit) {
      onStepCommit(step, choice, next);
      return;
    }
    if (!several) return send(next);
    onDraftChange({ step: last ? step : step + 1, entries: next });
  };
  const toggleOption = (label: string) => {
    const nextSet = new Set(selectedLabels);
    if (nextSet.has(label)) nextSet.delete(label);
    else nextSet.add(label);
    const ordered = options.map((option) => option.label).filter((value) => nextSet.has(value));
    const choice = multiChoice(ordered, entry.words);
    onDraftChange({
      step,
      entries: entries.map((held, index) => (index === step ? { ...held, choice } : held)),
    });
  };
  const type = (words: string) => {
    const typed = words.trim();
    const choice: QuestionAnswer | null = multi
      ? multiChoice(selectedLabels, words)
      : typed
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
    } else if (onStepCommit) {
      onStepCommit(step, entry.choice, entries);
    } else {
      onDraftChange({ step: step + 1, entries });
    }
  };
  const [otherStep, setOtherStep] = useState<number | null>(null);
  const otherOpen =
    otherStep === step ||
    entry.words.length > 0 ||
    entry.choice?.kind === "text" ||
    (entry.choice?.kind === "options" && Boolean(entry.choice.text));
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
  const hasFooterSubmit = several || multi;
  return (
    <TakeoverFrame labelledBy={titleId}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the FoldToggle inside is the keyboard toggle; the row click is a mouse convenience. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: same: a mouse convenience over the FoldToggle, keeping the heading outside any button. */}
      <div
        onClick={() => {
          if (onMinimize && !window.getSelection()?.toString()) onMinimize();
        }}
        className={cn(
          "-mx-1.5 -mt-1 flex items-start gap-[var(--chat-space-block)] rounded-lg px-1.5 py-1",
          onMinimize && "interactive cursor-pointer",
        )}
      >
        <div className="min-w-0 flex-1">
          {several ? (
            <p
              id={positionId}
              className="mb-0.5 px-[var(--chat-space-inline)] text-xs text-muted-foreground tabular-nums"
            >
              {t`${position} of ${count}`}
            </p>
          ) : null}
          <TakeoverTitle id={titleId}>{question}</TakeoverTitle>
        </div>
        {onMinimize ? (
          <FoldToggle
            open
            inline
            aria-label={t`Minimize question`}
            onToggle={(event) => {
              event.stopPropagation();
              onMinimize();
            }}
            className="mt-0.5 shrink-0 pr-1 text-xs"
          >
            {t`Hide`}
          </FoldToggle>
        ) : null}
      </div>
      <fieldset
        ref={optionList}
        data-ask-place=""
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={several ? positionId : undefined}
        className="flex min-w-0 flex-col gap-[var(--chat-space-inline)] outline-none"
      >
        {options.map((option) => {
          const selected = selectedLabels.includes(option.label);
          return (
            <button
              key={option.label}
              type="button"
              aria-pressed={selected}
              onClick={() => {
                if (multi) {
                  toggleOption(option.label);
                } else {
                  setOtherStep(null);
                  choose({ kind: "option", label: option.label });
                }
              }}
              className="focus-ring interactive flex w-full items-start gap-[var(--chat-space-block)] rounded-lg border border-border-subtle bg-background px-[var(--chat-space-block)] py-[var(--chat-space-inline)] text-left"
            >
              {multi ? (
                <span
                  aria-hidden
                  className={cn(
                    "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-muted-foreground/50 bg-transparent",
                  )}
                >
                  {selected ? <Check className="size-3" strokeWidth={2.5} /> : null}
                </span>
              ) : null}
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
          );
        })}
        {otherOpen ? (
          <div
            className={cn(
              "flex items-end gap-[var(--chat-space-inline)] rounded-lg border border-border-subtle bg-background py-1 pl-[var(--chat-space-block)] focus-within:border-focus",
              hasFooterSubmit ? "pr-[var(--chat-space-block)]" : "pr-1",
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
                if (multi ? entry.choice !== null : entry.choice?.kind === "text") forward();
              }}
              className="field-sizing-content max-h-40 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-muted-foreground"
            />
            {hasFooterSubmit ? null : (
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
          onClick={() => choose({ kind: "skipped" })}
        >
          {t`Skip`}
        </Button>
        {several && !hideSkipAll ? (
          <Button
            type="button"
            variant="quiet"
            size="sm"
            onClick={() =>
              send(entries.map(() => ({ choice: { kind: "skipped" as const }, words: "" })))
            }
          >
            {t`Skip all`}
          </Button>
        ) : null}
        {hasFooterSubmit ? (
          <div className="ml-auto flex items-center gap-[var(--chat-space-inline)]">
            {several && step > 0 ? (
              <Button
                type="button"
                variant="quiet"
                size="sm"
                onClick={() => onDraftChange({ step: step - 1, entries })}
              >
                {t`Back`}
              </Button>
            ) : null}
            {!several ? (
              <Button type="button" size="sm" disabled={entry.choice === null} onClick={forward}>
                {t`Send answer`}
              </Button>
            ) : last ? (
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

export function AskBar({
  variant,
  question,
  position,
  count,
  hasError = false,
  onExpand,
}: {
  variant: "minimized" | "strip";
  question: string;
  position: number;
  count: number;
  hasError?: boolean;
  onExpand: () => void;
}) {
  const expandRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (variant === "minimized" && document.activeElement === document.body) {
      expandRef.current?.focus({ preventScroll: true });
    }
  }, [variant]);

  const content = (
    <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
      {count > 1 ? (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {t`${position} of ${count}`}
        </span>
      ) : null}
      <span
        className={cn(
          "min-w-0 truncate",
          variant === "minimized"
            ? "text-sm font-medium text-foreground"
            : "text-xs text-muted-foreground",
        )}
      >
        {question}
      </span>
    </div>
  );

  if (variant === "strip") {
    return (
      <div
        data-ask-takeover="return-strip"
        className="flex items-center gap-[var(--chat-space-inline)] px-3 py-1.5"
      >
        <MessageCircleQuestion
          className={cn(
            "size-3.5 shrink-0",
            hasError ? "text-destructive" : "text-muted-foreground",
          )}
          aria-hidden
        />
        {content}
        <Button type="button" variant="quiet" size="xs" onClick={onExpand}>
          {t`Answer`}
        </Button>
      </div>
    );
  }

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the FoldToggle inside is the keyboard toggle; the row click is a mouse convenience.
    <section
      data-ask-takeover="minimized"
      aria-label={t`Minimized question`}
      onClick={onExpand}
      className={cn(
        "interactive flex w-full cursor-pointer items-center gap-[var(--chat-space-inline)] rounded-xl border bg-card px-3 py-2.5 shadow-raise",
        hasError ? "border-destructive/50" : "border-border",
      )}
    >
      <FoldToggle
        ref={expandRef}
        open={false}
        inline
        aria-label={t`Expand question`}
        onToggle={(event) => {
          event.stopPropagation();
          onExpand();
        }}
        className="min-w-0 flex-1 gap-[var(--chat-space-inline)]"
      >
        <MessageCircleQuestion
          className={cn("size-4 shrink-0", hasError ? "text-destructive" : "text-muted-foreground")}
          aria-hidden
        />
        {content}
      </FoldToggle>
    </section>
  );
}
