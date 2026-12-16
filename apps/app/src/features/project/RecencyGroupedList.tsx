import { t } from "@lingui/core/macro";
import type { ReactNode } from "react";
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";

const GROUPS = ["today", "yesterday", "week", "month", "earlier"] as const;
export type RecencyGroup = (typeof GROUPS)[number];

function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function daysBefore(dayStartMs: number, days: number): number {
  // Day arithmetic, not a fixed 86400000: a DST day is not 24 hours long.
  const date = new Date(dayStartMs);
  date.setDate(date.getDate() - days);
  return date.getTime();
}

function recencyGroup(iso: string, nowMs: number): RecencyGroup {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "earlier";
  const today = startOfDay(nowMs);
  if (at >= today) return "today";
  if (at >= daysBefore(today, 1)) return "yesterday";
  if (at >= daysBefore(today, 7)) return "week";
  if (at >= daysBefore(today, 30)) return "month";
  return "earlier";
}

function groupLabel(group: RecencyGroup): string {
  switch (group) {
    case "today":
      return t`Today`;
    case "yesterday":
      return t`Yesterday`;
    case "week":
      return t`Previous 7 days`;
    case "month":
      return t`Previous 30 days`;
    default:
      return t`Earlier`;
  }
}

function recencyGroups<T>(
  items: readonly T[],
  now: number,
  timestamp: (item: T) => string,
): { group: RecencyGroup; items: T[] }[] {
  return GROUPS.map((group) => ({
    group,
    items: items.filter((item) => recencyGroup(timestamp(item), now) === group),
  })).filter((bucket) => bucket.items.length > 0);
}

export function RecencyGroupedList<T>({
  items,
  now,
  timestamp,
  itemKey,
  renderItem,
  renderGroup,
}: {
  items: readonly T[];
  now: number;
  timestamp: (item: T) => string;
  itemKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
  renderGroup?: (group: { key: RecencyGroup; label: string; children: ReactNode }) => ReactNode;
}) {
  return (
    <div className="flex flex-col gap-5">
      {recencyGroups(items, now, timestamp).map((bucket) => {
        const label = groupLabel(bucket.group);
        const children = bucket.items.map((item) => (
          <li key={itemKey(item)}>{renderItem(item)}</li>
        ));
        if (renderGroup) {
          return renderGroup({ key: bucket.group, label, children });
        }
        return (
          <section key={bucket.group} aria-label={label}>
            <h2 className={cn("mb-1.5", role.subgroupLabel)}>{label}</h2>
            <ul className="flex flex-col gap-0.5">{children}</ul>
          </section>
        );
      })}
    </div>
  );
}
