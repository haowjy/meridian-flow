import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { FilePen, Plus, Radio, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Chip } from "@/components/ui/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChooserMark, DisclosureMark } from "@/components/ui/marks";
import { cn } from "@/lib/utils";

export type DraftVersion = {
  key: string;
  name: ReactNode;
  /** Set on the draft the chat on screen writes into. */
  chat?: boolean;
  detail?: ReactNode;
  note?: ReactNode;
  current: boolean;
  scope: boolean;
  onSelect: () => void;
};

export type DraftSwitcherProps = {
  label?: string;
  showing: "live" | "draft";
  drafts: readonly DraftVersion[];
  currentDraftName?: string;
  onShowLive?: () => void;
  onNewDraft?: () => void;
  onDeleteDraft?: () => void;
  touch?: boolean;
};

export function DraftSwitcher({
  label = t`Document version`,
  showing,
  drafts,
  currentDraftName,
  onShowLive,
  onNewDraft,
  onDeleteDraft,
  touch = false,
}: DraftSwitcherProps) {
  const scoped = drafts.filter((draft) => draft.scope);
  const others = drafts.filter((draft) => !draft.scope);
  const showDelete = Boolean(onDeleteDraft && showing === "draft");
  // With one draft "Draft" says it all; with several, the chip names which one is on screen.
  const chipName = showing === "draft" && drafts.length > 1 ? currentDraftName : undefined;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Chip
          asChild
          interactive
          dense
          tone={showing === "draft" ? "jade" : "neutral"}
          className={cn(
            "min-w-[4.25rem] max-w-[10rem] justify-between",
            touch &&
              "h-8 px-2.5 text-sm after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2 after:content-['']",
          )}
        >
          <button
            type="button"
            data-version-chip
            title={
              showing === "draft" && currentDraftName ? t`Draft: ${currentDraftName}` : undefined
            }
          >
            <span className="sr-only">
              {label}
              {showing === "draft" && currentDraftName && !chipName
                ? `: ${currentDraftName}, `
                : ": "}
            </span>
            <span className="min-w-0 truncate">
              {chipName ?? (showing === "draft" ? <Trans>Draft</Trans> : <Trans>Live</Trans>)}
            </span>
            <ChooserMark className="-mr-0.5" />
          </button>
        </Chip>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={touch ? "w-[min(18rem,calc(100vw-1rem))]" : "w-60"}
      >
        <DropdownMenuLabel>
          <Trans>Versions</Trans>
        </DropdownMenuLabel>
        {onShowLive ? (
          <DropdownMenuItem
            selected={showing === "live"}
            onSelect={showing === "live" ? undefined : onShowLive}
          >
            <Radio aria-hidden />
            <Trans>Live</Trans>
          </DropdownMenuItem>
        ) : null}
        {scoped.map((draft) => (
          <DraftVersionItem key={draft.key} draft={draft} />
        ))}
        {others.length > 0 ? <DropdownMenuSeparator /> : null}
        {others.length > 0 ? <OtherDrafts drafts={others} folded={scoped.length > 0} /> : null}
        {onNewDraft ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onNewDraft}>
              <NewDraftLabel />
            </DropdownMenuItem>
          </>
        ) : null}
        {showDelete ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onDeleteDraft}>
              <Trash2 aria-hidden />
              {currentDraftName ? (
                <Trans>Delete “{currentDraftName}”</Trans>
              ) : (
                <Trans>Delete draft</Trans>
              )}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The other owners' drafts, folded behind the scope's own unless one of them is on screen. The
 * menu remounts it on each open, so it folds again. Its toggle is a menu item, so arrows reach it, and picking it keeps the menu open.
 */
function OtherDrafts({ drafts, folded }: { drafts: readonly DraftVersion[]; folded: boolean }) {
  const [open, setOpen] = useState(() => !folded || drafts.some((draft) => draft.current));
  return (
    <>
      <DropdownMenuItem
        aria-expanded={open}
        onSelect={(event) => {
          event.preventDefault();
          setOpen(!open);
        }}
        className="text-muted-foreground"
      >
        <DisclosureMark open={open} />
        <Trans>Other drafts</Trans>
      </DropdownMenuItem>
      {open ? drafts.map((draft) => <DraftVersionItem key={draft.key} draft={draft} />) : null}
    </>
  );
}

const draftDetailRowClass = "h-auto min-h-8 items-start py-1.5 coarse:h-auto coarse:min-h-11";

function draftRowProps(draft: DraftVersion) {
  return {
    note: draft.detail ? undefined : draft.note,
    className: draft.detail ? draftDetailRowClass : undefined,
  };
}

export function NewDraftLabel() {
  return (
    <>
      <Plus aria-hidden />
      <Trans>New draft</Trans>
    </>
  );
}

function DraftVersionItem({ draft }: { draft: DraftVersion }) {
  return (
    <DropdownMenuItem
      selected={draft.current}
      onSelect={draft.current ? undefined : draft.onSelect}
      {...draftRowProps(draft)}
    >
      <DraftVersionLabel draft={draft} />
    </DropdownMenuItem>
  );
}

export function DraftVersionLabel({ draft }: { draft: DraftVersion }) {
  if (!draft.detail) {
    return (
      <>
        <FilePen aria-hidden />
        <span className="min-w-0 flex-1 truncate text-left">{draft.name}</span>
        <ChatDraftTag draft={draft} />
      </>
    );
  }
  return (
    <>
      <FilePen aria-hidden className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex w-full min-w-0 items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-left">{draft.name}</span>
          <ChatDraftTag draft={draft} />
          {draft.note ? (
            <span className="shrink-0 text-xs font-normal text-muted-foreground">{draft.note}</span>
          ) : null}
        </span>
        <span className="text-xs font-normal text-muted-foreground">{draft.detail}</span>
      </span>
    </>
  );
}

function ChatDraftTag({ draft }: { draft: DraftVersion }) {
  if (!draft.chat) return null;
  return (
    <span className="shrink-0 text-xs font-normal text-primary">
      <Trans>This chat</Trans>
    </span>
  );
}
