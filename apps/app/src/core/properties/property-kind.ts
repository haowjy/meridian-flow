import type { JsonValue } from "@meridian/contracts/threads";

export type PropertyKind = "text" | "number" | "boolean" | "date" | "list" | "complex";

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDateString(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function isPrimitiveList(value: JsonValue): value is (string | number | boolean)[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean",
    )
  );
}

export function inferPropertyKind(value: JsonValue): PropertyKind {
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  if (isPrimitiveList(value)) return "list";
  if (typeof value === "string" && isIsoDateString(value)) return "date";
  if (value === null || typeof value === "string") return "text";
  return "complex";
}

const KNOWN_LIST_KEYS = new Set(["tags", "aliases", "cssclasses"]);

export function defaultValueForNewProperty(
  key: string,
  listValueSuggestions?: Readonly<Record<string, readonly string[]>>,
): JsonValue {
  if (
    KNOWN_LIST_KEYS.has(key) ||
    (listValueSuggestions && Object.hasOwn(listValueSuggestions, key))
  ) {
    return [];
  }
  return "";
}

/** The value a new property's first typed text stands for: `007` and `1.50` stay text. */
export function valueFromFirstText(text: string): JsonValue {
  if (text === "true") return true;
  if (text === "false") return false;
  if (text.trim() !== "" && String(Number(text)) === text) return Number(text);
  return text;
}
