import { workLifecycleState } from "@meridian/contracts/works";
import { Archive, Circle, Layers, Trash2 } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import type { WorkRef } from "@/lib/work-name";
import { WorkName } from "./WorkName";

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
    work && !work.isNoWork && (work.archivedAt != null || work.deletedAt != null)
      ? workLifecycleState({
          archivedAt: work.archivedAt ?? null,
          deletedAt: work.deletedAt ?? null,
        })
      : "active";
  const Icon =
    !work || work.isNoWork
      ? Circle
      : lifecycle === "deleted"
        ? Trash2
        : lifecycle === "archived"
          ? Archive
          : Layers;
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1.5",
        lifecycle !== "active" && "text-muted-foreground",
        className,
      )}
      {...props}
    >
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      {work ? (
        <WorkName work={work} />
      ) : (
        <span className="min-w-0 truncate">{unavailableLabel}</span>
      )}
    </span>
  );
}
