import type { JsonValue } from "@meridian/contracts/threads";

export type PropertyKind = "text" | "number" | "boolean" | "date" | "datetime" | "list" | "complex";

/** The kinds a writer can pick; a nested value only an Agent can change. */
export type PickableKind = Exclude<PropertyKind, "complex">;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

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

export function isIsoDateTimeString(value: string): boolean {
  const match = ISO_DATETIME_RE.exec(value);
  if (!match || !isIsoDateString(match[1] ?? "")) return false;
  return Number(match[2]) < 24 && Number(match[3]) < 60 && Number(match[4] ?? 0) < 60;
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
  if (typeof value === "string" && isIsoDateTimeString(value)) return "datetime";
  if (value === null || typeof value === "string") return "text";
  return "complex";
}

const KNOWN_LIST_KEYS = new Set(["tags", "aliases", "cssclasses"]);

export function defaultValueForNewProperty(
  key: string,
  listValueSuggestions: ReadonlyMap<string, readonly string[]>,
): JsonValue {
  if (KNOWN_LIST_KEYS.has(key) || listValueSuggestions.has(key)) {
    return [];
  }
  return "";
}

/** The value a new property's first typed text stands for: `007` and `1.50` stay text. */
export function valueFromFirstText(text: string): JsonValue {
  if (text === "true") return true;
  if (text === "false") return false;
  const number = Number(text);
  return Number.isFinite(number) && String(number) === text ? number : text;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function localDate(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function textOf(value: JsonValue): string {
  if (value === null) return "";
  if (Array.isArray(value)) return value.map((item) => textOf(item)).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * The value a property takes when the writer picks a kind for it. Types are not stored apart from
 * the value, so every pick yields a value that already reads as that kind. A date-shaped text
 * still reads as a date.
 */
export function convertPropertyValue(
  value: JsonValue,
  kind: PickableKind,
  now: Date = new Date(),
): JsonValue {
  const text = textOf(value).trim();
  switch (kind) {
    case "text":
      return value === null ? null : textOf(value);
    case "list":
      if (Array.isArray(value)) return value;
      if (typeof value === "number" || typeof value === "boolean") return [value];
      return text
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    case "number": {
      if (typeof value === "number") return value;
      if (typeof value === "boolean") return value ? 1 : 0;
      const first = Array.isArray(value) ? textOf(value[0] ?? null) : text;
      const parsed = Number(first);
      return first !== "" && Number.isFinite(parsed) ? parsed : 0;
    }
    case "boolean":
      if (typeof value === "boolean") return value;
      if (typeof value === "number") return value !== 0;
      return text.toLowerCase() === "true";
    case "date":
      if (isIsoDateString(text)) return text;
      if (isIsoDateTimeString(text)) return text.slice(0, 10);
      return localDate(now);
    case "datetime":
      if (isIsoDateTimeString(text)) return text;
      if (isIsoDateString(text)) return `${text}T00:00`;
      return `${localDate(now)}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  }
}
