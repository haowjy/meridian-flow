import { plural, t } from "@lingui/core/macro";
import type { QuestionAnswer } from "@meridian/contracts/threads";
import { MessageCircleQuestion } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useAskReceipt } from "@/client/stores";
import { Button } from "@/components/ui/button";
import { FoldToggle } from "@/components/ui/fold-toggle";
import { cn } from "@/lib/utils";

export function AskReceipt({ threadId, turnId }: { threadId: string; turnId: string }) {
  const receipt = useAskReceipt(threadId, turnId);
  if (!receipt) return null;
  const { ask, resolution, pending } = receipt;
  if (resolution.kind === "answers") {
    return (
      <AskAnswersView
        questions={ask.payload.questions}
        answers={resolution.answers}
        pending={pending}
      />
    );
  }
  const summary = resolution.kind === "replied" ? t`Replied in chat` : t`Withdrawn`;
  if (ask.payload.questions.length > 1) {
    return (
      <QuestionsReceipt
        questions={ask.payload.questions}
        answers={null}
        summary={summary}
        pending={pending}
        defaultOpen={false}
      />
    );
  }
  return (
    <ReceiptLine pending={pending}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-muted-foreground">{ask.payload.questions[0].question}</span>
        <span>
          <Answer pending={pending}>{summary}</Answer>
          <Sending pending={pending} />
        </span>
      </span>
    </ReceiptLine>
  );
}

export type AskAnswersViewProps = {
  questions: readonly { readonly question: string }[];
  answers: readonly QuestionAnswer[];
  defaultOpen?: boolean;
  pending?: boolean;
  onChange?: (index: number) => void;
};

export function AskAnswersView({
  questions,
  answers,
  defaultOpen = false,
  pending = false,
  onChange,
}: AskAnswersViewProps) {
  if (questions.length > 1 || onChange) {
    return (
      <QuestionsReceipt
        questions={questions}
        answers={answers}
        summary={outcomeSummary(answers)}
        pending={pending}
        defaultOpen={defaultOpen}
        onChange={onChange}
      />
    );
  }
  return (
    <ReceiptLine pending={pending}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-muted-foreground">{questions[0].question}</span>
        <span>
          <Answer pending={pending}>{questionAnswerText(answers[0])}</Answer>
          <Sending pending={pending} />
        </span>
      </span>
    </ReceiptLine>
  );
}

function ReceiptLine({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <div
      className="flex min-w-0 items-start gap-[var(--chat-space-inline)] text-sm"
      data-ask-receipt=""
      data-ask-pending={pending ? "" : undefined}
    >
      <MessageCircleQuestion className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      {children}
    </div>
  );
}

function Answer({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <span className={cn("font-medium text-foreground", pending && "opacity-60")}>{children}</span>
  );
}

function Sending({ pending }: { pending: boolean }) {
  if (!pending) return null;
  return (
    <>
      <span className="sr-only">{t`Sending`}</span>
      <span
        aria-hidden
        className="ml-[var(--chat-space-inline)] inline-block size-1.5 -translate-y-px rounded-full bg-muted-foreground align-middle motion-safe:animate-pulse"
      />
    </>
  );
}

function QuestionsReceipt({
  questions,
  answers,
  summary,
  pending,
  defaultOpen,
  onChange,
}: {
  questions: readonly { readonly question: string }[];
  answers: readonly QuestionAnswer[] | null;
  summary: string;
  pending: boolean;
  defaultOpen: boolean;
  onChange?: (index: number) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const count = questions.length;
  const panelId = useId();
  return (
    <ReceiptLine pending={pending}>
      <div className="min-w-0 flex-1">
        <FoldToggle
          open={open}
          onToggle={() => setOpen((value) => !value)}
          aria-controls={panelId}
          inline
          multiline
          className="-mx-1 max-w-full px-1"
        >
          <span className="min-w-0">
            <span className="text-muted-foreground">
              {plural(count, { one: "# question:", other: "# questions:" })}
            </span>{" "}
            <Answer pending={pending}>{summary}</Answer>
            <Sending pending={pending} />
          </span>
        </FoldToggle>
        <ol
          id={panelId}
          hidden={!open}
          className="mt-[var(--chat-space-inline)] flex flex-col gap-[var(--chat-space-inline)] pl-4"
        >
          {questions.map((item, index) => (
            <li key={index} className="group/answer flex min-w-0 items-baseline gap-2">
              <span className="min-w-0">
                <span className="text-muted-foreground">{item.question}</span>
                {answers?.[index] ? (
                  <>
                    {" "}
                    <Answer pending={pending}>{questionAnswerText(answers[index])}</Answer>
                  </>
                ) : null}
              </span>
              {onChange ? (
                <Button
                  type="button"
                  variant="quiet"
                  size="xs"
                  className="ml-auto shrink-0"
                  onClick={() => onChange(index)}
                  aria-label={t`Change answer: ${item.question}`}
                >
                  {t`Change`}
                </Button>
              ) : null}
            </li>
          ))}
        </ol>
      </div>
    </ReceiptLine>
  );
}

function outcomeSummary(answers: readonly QuestionAnswer[]): string {
  const count = (kinds: QuestionAnswer["kind"][]) =>
    answers.filter((answer) => kinds.includes(answer.kind)).length;
  const answered = count(["option", "options", "text"]);
  const skipped = count(["skipped"]);
  return [
    answered ? plural(answered, { one: "# answered", other: "# answered" }) : null,
    skipped ? plural(skipped, { one: "# skipped", other: "# skipped" }) : null,
  ]
    .filter((part): part is string => part !== null)
    .join(t`, `);
}

function questionAnswerText(answer: QuestionAnswer): string {
  switch (answer.kind) {
    case "option":
      return answer.label;
    case "options":
      return (answer.text ? [...answer.labels, answer.text] : answer.labels).join(t`, `);
    case "text":
      return answer.text;
    case "skipped":
      return t`Skipped`;
  }
}
