import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { isWorkArchived, type Work } from "@meridian/contracts/works";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useWorkMutations, WorkCommandRefused } from "@/client/query/work-mutations";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineEditTextarea } from "@/components/ui/inline-edit";
import { cn } from "@/lib/utils";

const bodyText = "max-w-3xl whitespace-pre-wrap break-words";
const goalAction =
  "focus-ring min-h-6 rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground coarse:min-h-11";

function goalParagraphs(goal: string): string[] {
  return goal.trim().split(/\n\s*\n/);
}

export function WorkGoal({
  work,
  projectId,
  canEdit = true,
}: {
  work: Work;
  projectId: string;
  canEdit?: boolean;
}) {
  const { update } = useWorkMutations(projectId);
  const [editing, setEditing] = useState(false);
  const readOnly = !canEdit || isWorkArchived(work);
  const save = useCallback(
    (goal: string) => {
      void update({ workId: work.id, data: { goal } }, { keepFailure: true }).then((error) => {
        if (error && !(error instanceof WorkCommandRefused))
          notifyFailure({
            key: `work-goal:${work.id}`,
            title: t`Couldn't save the goal`,
            detail: error,
          });
      });
    },
    [update, work.id],
  );
  const display = useRef<HTMLDivElement | null>(null);
  const goalId = useId();
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  // An expanded goal can't be measured for clamping, so new text starts
  // folded and is measured afresh: a short one then drops Show less.
  const [shownGoal, setShownGoal] = useState(work.goal);
  if (shownGoal !== work.goal) {
    setShownGoal(work.goal);
    setExpanded(false);
  }
  useEffect(() => {
    const node = display.current;
    if (editing || !node || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      if (!expanded) setOverflows(node.scrollHeight > node.clientHeight + 1);
    };
    if (expanded) setOverflows(true);
    else measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [editing, work.goal, expanded]);
  const clamped = overflows && !expanded;
  if (readOnly && !editing && !work.goal) return null;
  const hasActions = overflows || !readOnly;
  return (
    <div className="min-w-0 text-prose text-foreground">
      {editing ? (
        <GoalEditor goal={work.goal ?? ""} save={save} onBlur={() => setEditing(false)} />
      ) : !work.goal ? (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className={cn(
            bodyText,
            "inline-edit-trigger focus-ring block text-left text-muted-foreground coarse:min-h-11",
          )}
        >
          {t`Add a goal for this Work`}
        </button>
      ) : (
        <>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut; the Show more button below is the keyboard path. */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: as above. */}
          <div
            ref={display}
            id={goalId}
            onClick={() => {
              if (clamped && !window.getSelection()?.toString()) setExpanded(true);
            }}
            className={cn(
              "max-w-3xl break-words [&>p+p]:mt-3",
              !expanded && "line-clamp-3",
              clamped && "cursor-pointer",
            )}
          >
            {goalParagraphs(work.goal).map((paragraph, index) => (
              <p key={index} className="whitespace-pre-wrap">
                {paragraph}
              </p>
            ))}
          </div>
          {hasActions ? (
            <div className="mt-1 flex items-center gap-4">
              {overflows ? (
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={goalId}
                  className={goalAction}
                  onClick={() => setExpanded((open) => !open)}
                >
                  {expanded ? <Trans>Show less</Trans> : <Trans>Show more</Trans>}
                </button>
              ) : null}
              {readOnly ? null : (
                <button type="button" onClick={() => setEditing(true)} className={goalAction}>
                  <Trans>Edit goal</Trans>
                </button>
              )}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

function GoalEditor({
  goal,
  save,
  onBlur,
}: {
  goal: string;
  save: (goal: string) => void;
  onBlur: () => void;
}) {
  const [draft, setDraft] = useState(goal);
  const original = useRef(goal.trim());
  const pending = useRef(original.current);
  const control = useRef<HTMLTextAreaElement>(null);
  const flush = useCallback(() => {
    const next = pending.current;
    if (original.current === next) return;
    original.current = next;
    save(next);
  }, [save]);
  useLayoutEffect(() => {
    const editor = control.current;
    editor?.focus();
    editor?.setSelectionRange(editor.value.length, editor.value.length);
  }, []);
  // Dismissing the dialog or navigating can remove the focused field without firing blur.
  useEffect(() => flush, [flush]);
  return (
    <InlineEditTextarea
      ref={control}
      value={draft}
      aria-label={t`Goal`}
      placeholder={t`Add a goal for this Work`}
      onChange={(event) => {
        const next = event.currentTarget.value;
        pending.current = next.trim();
        setDraft(next);
      }}
      onBlur={() => {
        flush();
        onBlur();
      }}
      className={cn(bodyText, "coarse:min-h-11")}
    />
  );
}
