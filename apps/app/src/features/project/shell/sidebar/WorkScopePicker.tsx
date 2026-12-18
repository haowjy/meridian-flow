import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useWorks } from "@/client/query/useWorks";
import { useWorkMutations } from "@/client/query/work-mutations";
import { workStateIn } from "@/client/query/work-state";
import { WorkIdentity } from "@/components/app/WorkIdentity";
import { Chip } from "@/components/ui/chip";
import { useDensityPopoverCollisionProps } from "@/components/ui/density-popover-collision";
import { dropdownSurfaceVariants } from "@/components/ui/dropdown-presentation";
import { ChooserMark } from "@/components/ui/marks";
import { focusPickerOnOpen } from "@/components/ui/picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";
import { useWorkReviewCount } from "../../tree-version";
import { WorkMenuPanel } from "../../work/WorkMenuPanel";

export function WorkScopePicker({
  projectId,
  workId,
  onPick,
  onManage,
  className,
}: {
  projectId: string;
  workId: string | null;
  onPick: (workId: string) => void;
  onManage?: () => void;
  className?: string;
}) {
  const densityPopoverCollisionProps = useDensityPopoverCollisionProps();
  const [open, setOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const { works, deleted, noWork, nameOf } = useWorks(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const { unarchive } = useWorkMutations(projectId);
  const state = workStateIn({ works, deleted, noWork }, workId);
  const scoped = state.kind === "unknown" ? null : state.work;
  const ended = state.kind === "ended" ? state : null;
  const scopedName = ended ? nameOf(ended.work) : "";
  const pending = useWorkReviewCount(scoped?.isNoWork ? null : scoped);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-expanded={open}
          aria-haspopup="dialog"
          className={cn(
            "focus-ring flex h-8 coarse:h-11 shrink-0 items-center gap-2 rounded-md bg-ink-fill px-2 text-left transition-colors hover:bg-ink-fill-strong popup-open:bg-ink-fill-strong",
            role.row,
            className,
          )}
        >
          {scoped ? (
            <WorkIdentity
              work={scoped}
              unavailableLabel={t`Not in a Work`}
              className="min-w-0 flex-1 font-medium"
            />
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
          focusPickerOnOpen(contentRef.current);
        }}
      >
        <WorkMenuPanel
          projectId={projectId}
          currentWorkId={workId}
          onClose={() => setOpen(false)}
          onChoose={(target) => onPick(target.id)}
          onManage={onManage}
          unarchiveAction={
            ended && !ended.deleted && canEditSpace
              ? {
                  label: t`Unarchive ${scopedName}`,
                  onSelect: () => {
                    setOpen(false);
                    void unarchive({ workId: ended.work.id });
                  },
                }
              : null
          }
        />
      </PopoverContent>
    </Popover>
  );
}
