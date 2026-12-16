import { t } from "@lingui/core/macro";
import { Plural } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { FoldToggle } from "@/components/ui/fold-toggle";
import { DraftNoticeLine, noticeAction } from "@/features/draft-review/CommandNotice";
import { DraftChangeList } from "@/features/draft-review/DraftChangeList";
import { ReviewActions } from "@/features/draft-review/ReviewActions";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { useFocusSuccession } from "@/lib/focus-follow";
import type { DraftDockModel } from "./useDraftDock";

export function DraftDock({ dock }: { dock: DraftDockModel }) {
  const [expanded, setExpanded] = useState(false);
  const touch = useCoarsePointer();

  const root = useRef<HTMLDivElement>(null);
  useFocusSuccession(root, dock.mounted, noticeAction);
  const count = dock.totalCount;
  if (!dock.mounted) return null;

  return (
    <div
      ref={root}
      className="@container/dock -mb-3 rounded-t-lg bg-review pb-3"
      data-draft-dock="settled"
    >
      {dock.notice ? (
        <DraftNoticeLine
          notice={dock.notice}
          className={count > 0 ? "border-b border-border-subtle" : undefined}
        />
      ) : null}
      {count > 0 ? (
        // biome-ignore lint/a11y/useKeyWithClickEvents: the FoldToggle inside is the keyboard toggle; the row's click is a mouse convenience.
        // biome-ignore lint/a11y/noStaticElementInteractions: same: a mouse convenience over the FoldToggle.
        <div
          onClick={() => setExpanded((value) => !value)}
          className="flex cursor-pointer items-center gap-x-[var(--chat-space-inline)] min-h-(--strip-row) py-1 pr-2 pl-[var(--chat-card-pad-x)] text-xs text-foreground @max-[25rem]/dock:gap-x-1 @max-[25rem]/dock:pl-1"
        >
          <FoldToggle
            open={expanded}
            onToggle={(event) => {
              event.stopPropagation();
              setExpanded((value) => !value);
            }}
            inline
            className="coarse:min-h-11 min-w-0 flex-1"
          >
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-jade-text" />
            <span className="min-w-0 truncate text-foreground @max-[14rem]/dock:sr-only">
              <Plural value={count} one="# change" other="# changes" />
            </span>
            <span
              aria-hidden
              className="hidden min-w-0 truncate font-medium text-foreground tabular-nums @max-[14rem]/dock:inline"
            >
              {count}
            </span>
          </FoldToggle>
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: Stops the verb buttons from also toggling this row. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: As above. */}
          <div
            className="ml-auto flex max-w-full shrink-0 items-center justify-end"
            onClick={(event) => event.stopPropagation()}
          >
            {dock.canDiscard || dock.canApply ? (
              <ReviewActions
                scope="document"
                labels={{
                  apply: t`Apply this chat's draft`,
                  discard: t`Discard this chat's draft`,
                }}
                density="full"
                disabled={!dock.canCommand}
                onDiscard={dock.canDiscard ? dock.discard : undefined}
                onApply={dock.canApply ? dock.apply : undefined}
              />
            ) : null}
          </div>
        </div>
      ) : null}
      {expanded && count > 0 ? (
        <DraftChangeList
          projectId={dock.projectId}
          draftId={dock.draftId}
          groups={dock.groups}
          faults={dock.faults}
          controller={dock.controller}
          touch={touch}
          className="app-scroll max-h-[min(40svh,20rem)] px-1"
        />
      ) : null}
    </div>
  );
}
