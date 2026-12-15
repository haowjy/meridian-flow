import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { FilePen, Plus, Radio, Trash2 } from "lucide-react";
import { type ReactNode, type Ref, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  dropdownMenuSeparatorClass,
  dropdownRowVariants,
} from "@/components/ui/dropdown-presentation";
import { handleListKeys } from "@/components/ui/list-keys";
import { DisclosureMark } from "@/components/ui/marks";
import { cn } from "@/lib/utils";
import { DraftChipFace, draftChipHitClass } from "./DraftChip";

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
  owner?: ReactNode;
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
  owner,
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
      <DropdownMenuTrigger data-version-chip className={draftChipHitClass(touch)}>
        <span className="sr-only">{label}: </span>
        <DraftChipFace
          state={showing === "draft" ? "reviewing" : drafts.length > 0 ? "pending" : "live"}
          menu
          touch={touch}
        >
          {showing === "draft" ? (
            owner ? (
              <Trans>Draft: {owner}</Trans>
            ) : (
              <Trans>Draft</Trans>
            )
          ) : (
            <Trans>Live</Trans>
          )}
        </DraftChipFace>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={touch ? "w-[min(18rem,calc(100vw-1rem))]" : "w-60"}
      >
        <DropdownMenuLabel>
          <Trans>Versions</Trans>
        </DropdownMenuLabel>
        {onShowLive ? (
          <VersionItem current={showing === "live"} onSelect={onShowLive}>
            <Radio aria-hidden />
            <Trans>Live</Trans>
          </VersionItem>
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
  as,
  drafts,
  onNewDraft,
  rowRef,
  label,
}: {
  as: "menu" | "radio";
  drafts: readonly DraftVersion[];
  onNewDraft?: () => void;
  rowRef?: (draft: DraftVersion, index: number) => Ref<HTMLButtonElement> | undefined;
  label?: string;
}) {
  const Row = as === "menu" ? MenuRow : PanelRow;
  const rows = drafts.map((draft, index) => (
    <Row
      key={draft.key}
      checked={draft.current}
      onSelect={draft.onSelect}
      rowRef={rowRef?.(draft, index)}
      note={draft.detail ? undefined : draft.note}
      className={draft.detail ? draftDetailRowClass : undefined}
    >
      <DraftVersionLabel draft={draft} />
    </Row>
  ));
  const create = onNewDraft ? (
    <>
      {as === "menu" ? (
        <DropdownMenuSeparator />
      ) : (
        <hr className={cn("border-0", dropdownMenuSeparatorClass)} />
      )}
      <Row onSelect={onNewDraft}>
        <NewDraftLabel />
      </Row>
    </>
  ) : null;
  if (as === "menu")
    return (
      <>
        {rows}
        {create}
      </>
    );
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" onKeyDown={handleListKeys}>
      <div role="radiogroup" aria-label={label}>
        {rows}
      </div>
      {create}
    </fieldset>
  );
}

type RowProps = {
  checked?: boolean;
  onSelect: () => void;
  rowRef?: Ref<HTMLButtonElement>;
  note?: ReactNode;
  className?: string;
  children: ReactNode;
};

function MenuRow({ checked, onSelect, note, className, children }: RowProps) {
  return (
    <DropdownMenuItem
      selected={checked}
      note={note}
      onSelect={checked ? undefined : onSelect}
      className={className}
    >
      {children}
    </DropdownMenuItem>
  );
}

function PanelRow({ checked, onSelect, rowRef, note, className, children }: RowProps) {
  return (
    <Button
      data-list-item
      ref={rowRef}
      role={checked === undefined ? undefined : "radio"}
      aria-checked={checked}
      variant="ghost"
      className={cn(
        dropdownRowVariants({ selected: checked ?? false }),
        "[&_svg:not([class*='text-'])]:text-muted-foreground",
        className,
      )}
      onClick={onSelect}
    >
      {children}
      {note ? (
        <span className="ml-auto shrink-0 pl-4 text-xs font-normal text-muted-foreground">
          {note}
        </span>
      ) : null}
    </Button>
  );
}

const draftDetailRowClass = "h-auto min-h-8 items-start py-1.5 coarse:h-auto coarse:min-h-11";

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
    <MenuRow
      checked={draft.current}
      onSelect={draft.onSelect}
      note={draft.detail ? undefined : draft.note}
      className={draft.detail ? draftDetailRowClass : undefined}
    >
      <DraftVersionLabel draft={draft} />
    </MenuRow>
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

function VersionItem({
  current,
  onSelect,
  children,
}: {
  current: boolean;
  onSelect?: () => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenuItem selected={current} onSelect={current ? undefined : onSelect}>
      {children}
    </DropdownMenuItem>
  );
}
