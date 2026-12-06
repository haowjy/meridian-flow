import { t } from "@lingui/core/macro";

import { i18n } from "./i18n";

const MINUTE_MS = 60_000;

/** "7m ago", "in 3h", "yesterday"; an absolute date beyond a week. */
export function formatRelativeTime(value: string | Date, now: number): string {
  const then = new Date(value);
  const minutes = Math.trunc((then.getTime() - now) / MINUTE_MS);
  if (minutes === 0) return t`just now`;
  const format = new Intl.RelativeTimeFormat(i18n.locale, { numeric: "auto", style: "narrow" });
  if (Math.abs(minutes) < 60) return format.format(minutes, "minute");
  const hours = Math.trunc(minutes / 60);
  if (Math.abs(hours) < 24) return format.format(hours, "hour");
  const days = Math.trunc(hours / 24);
  if (Math.abs(days) < 7) return format.format(days, "day");

  const sameYear = then.getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(i18n.locale, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(then);
}

/** Time since `iso` for dense list rows: "now", "5m", "3h", "2d". */
export function formatElapsed(iso: string, now: number): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const minutes = Math.floor(Math.max(0, now - then) / MINUTE_MS);
  if (minutes < 1) return t`now`;
  const hours = Math.floor(minutes / 60);
  if (hours < 1) return elapsedUnit(minutes, "minute");
  if (hours < 24) return elapsedUnit(hours, "hour");
  return elapsedUnit(Math.floor(hours / 24), "day");
}

function elapsedUnit(value: number, unit: "minute" | "hour" | "day"): string {
  return new Intl.NumberFormat(i18n.locale, { style: "unit", unit, unitDisplay: "narrow" }).format(
    value,
  );
}
