import { t } from "@lingui/core/macro";
import { workLifecycleState } from "@meridian/contracts/works";
import { Archive, Circle, Layers, Trash2 } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { type WorkRef, workDisplayName } from "@/lib/work-name";
import { WorkName } from "./WorkName";

export const WORK_LIFECYCLE_ICON = { active: Layers, archived: Archive, deleted: Trash2 };

export function WorkIdentity({
  work,
  unavailableLabel,
  className,
  ...props
}: Omit<ComponentProps<"span">, "children"> & {
  work: WorkRef | null | undefined;
  unavailableLabel: string;
}) {
  const lifecycle =
    work && !work.isNoWork
      ? workLifecycleState({
          archivedAt: work.archivedAt ?? null,
          deletedAt: work.deletedAt ?? null,
        })
      : null;
  const Icon = lifecycle ? WORK_LIFECYCLE_ICON[lifecycle] : Circle;
  const ended =
    lifecycle === "deleted" ? t`(Deleted)` : lifecycle === "archived" ? t`(Archived)` : null;
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1.5",
        ended && "text-muted-foreground",
        className,
      )}
      title={work && ended ? `${workDisplayName(work)} ${ended}` : undefined}
      {...props}
    >
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      {work ? (
        <WorkName work={work} />
      ) : (
        <span className="min-w-0 truncate">{unavailableLabel}</span>
      )}
      {ended ? <span className="sr-only">{ended}</span> : null}
    </span>
  );
}
