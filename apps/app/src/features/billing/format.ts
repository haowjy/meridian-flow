import { i18n } from "@/lib/i18n";

export function formatCredits(value: number): string {
  return new Intl.NumberFormat(i18n.locale).format(value);
}

/** Credits that arrived or left, with an explicit sign. */
export function formatCreditsDelta(value: number): string {
  return `${value > 0 ? "+" : ""}${formatCredits(value)}`;
}
