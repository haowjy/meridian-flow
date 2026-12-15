import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useWorks } from "@/client/query/useWorks";
import { workStateIn } from "@/client/query/work-state";
import { WorkIdentity } from "@/components/app/WorkIdentity";
import { Chip } from "@/components/ui/chip";
import { useDensityPopoverCollisionProps } from "@/components/ui/density-popover-collision";
import { dropdownSurfaceVariants } from "@/components/ui/dropdown-presentation";
import { ChooserMark, LabelNote } from "@/components/ui/marks";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";
import { useWorkReviewCount } from "../../tree-version";
import { useBringWorkBack } from "../../work/EndedWorkNotice";
import { useManageWorks } from "../../work/ManageWorksDialog";
import {
  deriveWorkPickerViewModel,
  type WorkCatalogView,
  WorkMenuPanel,
} from "../../work/WorkMenuPanel";

export function WorkScopePicker({
  projectId,
  workId,
  onPick,
  onManage,
}: {
  projectId: string;
  workId: string | null;
  onPick: (workId: string) => void;
  onManage: () => void;
}) {
  const densityPopoverCollisionProps = useDensityPopoverCollisionProps();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const retryRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const { works, deleted, noWork, nameOf, status, isFetching, refetch } = useWorks(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const bringBack = useBringWorkBack(projectId);
  const manageWorks = useManageWorks();
  const state = workStateIn({ works, deleted, noWork }, workId);
  const scoped = state.kind === "unknown" ? null : state.work;
  const ended = state.kind === "ended" ? state : null;
  const scopedName = ended ? nameOf(ended.work) : "";
  const pending = useWorkReviewCount(scoped?.isNoWork ? null : scoped);

  const catalog: WorkCatalogView =
    status === "error"
      ? { status: "error", retry: refetch }
      : noWork
        ? { status: "ready", works: works ?? [], noWork, refreshing: isFetching }
        : { status: "loading" };
  const view = deriveWorkPickerViewModel(catalog, query);

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-expanded={open}
          aria-haspopup="dialog"
          className={cn(
            "focus-ring mx-2 flex h-8 coarse:h-11 shrink-0 items-center gap-2 rounded-md px-2 text-left",
            role.row,
            role.selected,
          )}
        >
          {scoped ? (
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <WorkIdentity
                work={scoped}
                unavailableLabel={t`No Work`}
                className="min-w-0 font-medium"
              />
              {ended ? (
                <LabelNote className="shrink-0">
                  {ended.deleted ? <Trans>Deleted</Trans> : <Trans>Archived</Trans>}
                </LabelNote>
              ) : null}
            </span>
          ) : (
            <span className={cn("min-w-0 flex-1 truncate", role.secondary)}>
              <Trans>Loading Works…</Trans>
            </span>
          )}
          {pending > 0 ? (
            <Chip kind="count" tone="jade">
              <span aria-hidden>{pending}</span>
              <span className="sr-only">
                {plural(pending, { one: "# change to review", other: "# changes to review" })}
              </span>
            </Chip>
          ) : null}
          <ChooserMark />
        </button>
      </PopoverTrigger>
      <PopoverContent
        {...densityPopoverCollisionProps}
        ref={contentRef}
        align="start"
        className={cn(
          dropdownSurfaceVariants({ measure: "identity" }),
          "w-[var(--radix-popover-trigger-width)] min-w-56",
        )}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (
            searchRef.current ??
            selectedRef.current ??
            firstRef.current ??
            contentRef.current?.querySelector<HTMLElement>("[data-list-item]")
          )?.focus();
        }}
      >
        <WorkMenuPanel
          projectId={projectId}
          purposeLabel={t`Switch Work`}
          view={view}
          currentWorkId={workId}
          onQueryChange={setQuery}
          onChoose={(target) => {
            changeOpen(false);
            onPick(target.id);
          }}
          restoreAction={
            ended && canEditSpace
              ? {
                  label: ended.deleted ? t`Restore ${scopedName}` : t`Unarchive ${scopedName}`,
                  onSelect: () => {
                    changeOpen(false);
                    void bringBack(ended.work);
                  },
                }
              : null
          }
          onNewWork={
            canEditSpace && manageWorks
              ? () => {
                  changeOpen(false);
                  manageWorks.openCreate((id) => onPick(id));
                }
              : undefined
          }
          onManage={
            canEditSpace
              ? () => {
                  changeOpen(false);
                  onManage();
                }
              : undefined
          }
          searchRef={searchRef}
          focusRefs={{ selected: selectedRef, first: firstRef, retry: retryRef }}
        />
      </PopoverContent>
    </Popover>
  );
}
