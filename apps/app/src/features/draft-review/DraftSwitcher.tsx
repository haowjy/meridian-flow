import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { FilePen, Plus, Radio, Trash2 } from "lucide-react";
import { type ReactNode, type Ref, useState } from "react";
import { Chip } from "@/components/ui/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { handleListKeys } from "@/components/ui/list-keys";
import { ChooserMark, DisclosureMark } from "@/components/ui/marks";
import { PickerRow, PickerSeparator } from "@/components/ui/picker";
import { cn } from "@/lib/utils";

export type DraftVersion = {
  key: string;
  name: ReactNode;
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

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Chip
          asChild
          interactive
          dense
          tone={showing === "draft" ? "jade" : "neutral"}
          className={cn(
            "min-w-[3.25rem] justify-between gap-0.5 px-1.5",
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
              {showing === "draft" && currentDraftName ? `: ${currentDraftName}, ` : ": "}
            </span>
            <span>{showing === "draft" ? <Trans>Draft</Trans> : <Trans>Live</Trans>}</span>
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

export function WorkDraftRows({
  drafts,
  onNewDraft,
  rowRef,
  label,
}: {
  drafts: readonly DraftVersion[];
  onNewDraft?: () => void;
  rowRef?: (draft: DraftVersion, index: number) => Ref<HTMLButtonElement> | undefined;
  label?: string;
}) {
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" onKeyDown={handleListKeys}>
      <div role="radiogroup" aria-label={label}>
        {drafts.map((draft, index) => (
          <PickerRow
            key={draft.key}
            checked={draft.current}
            onSelect={draft.onSelect}
            ref={rowRef?.(draft, index)}
            {...draftRowProps(draft)}
          >
            <DraftVersionLabel draft={draft} />
          </PickerRow>
        ))}
      </div>
      {onNewDraft ? (
        <>
          <PickerSeparator />
          <PickerRow onSelect={onNewDraft}>
            <NewDraftLabel />
          </PickerRow>
        </>
      ) : null}
    </fieldset>
  );
}

const draftDetailRowClass = "h-auto min-h-8 items-start py-1.5 coarse:h-auto coarse:min-h-11";

function draftRowProps(draft: DraftVersion) {
  return {
    note: draft.detail ? undefined : draft.note,
    className: draft.detail ? draftDetailRowClass : undefined,
  };
}

function NewDraftLabel() {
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

function DraftVersionLabel({ draft }: { draft: DraftVersion }) {
  if (!draft.detail) {
    return (
      <>
        <FilePen aria-hidden />
        <span className="min-w-0 flex-1 truncate text-left">{draft.name}</span>
      </>
    );
  }
  return (
    <>
      <FilePen aria-hidden className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex w-full min-w-0 items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-left">{draft.name}</span>
          {draft.note ? (
            <span className="shrink-0 text-xs font-normal text-muted-foreground">{draft.note}</span>
          ) : null}
        </span>
        <span className="text-xs font-normal text-muted-foreground">{draft.detail}</span>
      </span>
    </>
  );
}
