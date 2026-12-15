import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { FoldToggle } from "./fold-toggle";
import { role } from "./roles";

export type SectionFold = { open: boolean; onToggle: (open: boolean) => void };

export function ListSectionHeader({
  label,
  heading,
  level = 3,
  title,
  fold,
  foldedMark,
  actions,
  headerProps,
  className,
}: {
  label: string;
  heading?: ReactNode;
  level?: 2 | 3;
  title?: string;
  fold?: SectionFold;
  foldedMark?: ReactNode;
  actions?: ReactNode;
  headerProps?: HTMLAttributes<HTMLElement>;
  className?: string;
}) {
  const Heading = level === 2 ? "h2" : "h3";
  const look = level === 2 ? role.groupLabel : role.subgroupLabel;
  const name = <span className="min-w-0 truncate">{label}</span>;
  return (
    <div
      {...headerProps}
      className={cn(
        "@container/section-header mx-2 flex min-h-7 shrink-0 items-center gap-1",
        className,
      )}
    >
      <Heading
        title={title}
        aria-label={fold ? undefined : (title ?? (heading ? label : undefined))}
        className={cn(
          "flex min-w-0 flex-1 items-center self-stretch overflow-hidden",
          !fold && "pr-1 pl-1.5",
          look,
        )}
      >
        {fold ? (
          <FoldToggle
            open={fold.open}
            onToggle={() => fold.onToggle(!fold.open)}
            aria-label={title}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") fold.onToggle(false);
              if (event.key === "ArrowRight") fold.onToggle(true);
            }}
            className={cn("flex-1 self-stretch px-1.5", look)}
          >
            {name}
            {fold.open ? null : foldedMark}
          </FoldToggle>
        ) : (
          (heading ?? name)
        )}
      </Heading>
      {actions ? (
        <span className="flex shrink-0 items-center gap-1 @max-[220px]/section-header:gap-0">
          {actions}
        </span>
      ) : null}
    </div>
  );
}

export function ListSection({
  children,
  ...header
}: Parameters<typeof ListSectionHeader>[0] & { children: ReactNode }) {
  return (
    <section aria-label={header.label} className="pt-2">
      <ListSectionHeader {...header} />
      {header.fold && !header.fold.open ? null : <div className="px-2">{children}</div>}
    </section>
  );
}
