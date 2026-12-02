import { msg } from "@lingui/core/macro";

import { i18n } from "./i18n";

export function formatRelativeTime(value: string | Date, now: number): string {
  const then = new Date(value);
  const diffMs = now - then.getTime();
  const minutes = Math.floor(diffMs / (60 * 1000));
  if (minutes < 1) return i18n._(msg`just now`);
  if (minutes < 60) return i18n._(msg`${minutes}m ago`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return i18n._(msg`${hours}h ago`);
  const days = Math.floor(hours / 24);
  if (days < 7) return i18n._(msg`${days}d ago`);

  const sameYear = then.getFullYear() === new Date(now).getFullYear();
  const formatter = new Intl.DateTimeFormat(i18n.locale, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return formatter.format(then);
}
