import { i18n } from "@/lib/i18n";

export function compactCount(value: number): string {
  return new Intl.NumberFormat(i18n.locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}
