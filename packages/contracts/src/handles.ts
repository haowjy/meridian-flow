import { isUuid } from "./request-id.js";

export const HANDLE_LETTERS = { chat: "c", subagent: "p", work: "w", edit: "e" } as const;
export type HandleKind = keyof typeof HANDLE_LETTERS;

export type ThreadHandleKind = "primary" | "subagent";

const HANDLE_PATTERN = /^([a-z])([1-9][0-9]*)$/;
const MODEL_HANDLE_PATTERN = /^@?([a-z])0*([1-9][0-9]*)$/i;
const ANY_CASE_HANDLE_PATTERN = /^([a-zA-Z])([1-9][0-9]*)$/;
const LEADING_ZERO_PATTERN = /^[a-zA-Z]0[0-9]*$/;
// `<space-slug>/<ref>` or twin `<space-slug>~<n>/<ref>` (n >= 2), forgiving leading `@`,
// case, and leading zeros on the ref (`@Ashen-Vale/C014` → `ashen-vale/c14`).
const OUTSIDE_CHAT_HANDLE_PATTERN =
  /^@?([a-z0-9]+(?:-[a-z0-9]+)*)(~(?:[2-9][0-9]*|1[0-9]+))?\/([a-z])0*([1-9][0-9]*)$/i;

declare const workHandleBrand: unique symbol;

export type WorkHandle = string & { readonly [workHandleBrand]: "WorkHandle" };

export interface ParsedHandle {
  kind: HandleKind;
  n: number;
  handle: string;
}

export function formatHandle(kind: HandleKind, n: number): string {
  return `${HANDLE_LETTERS[kind]}${n}`;
}

function handleKindFor(letter: string): HandleKind | undefined {
  return (Object.keys(HANDLE_LETTERS) as HandleKind[]).find(
    (candidate) => HANDLE_LETTERS[candidate] === letter,
  );
}

export const UNTITLED_CHAT_LABEL = "Untitled chat";

export function formatHandleLabel(
  handle: string,
  label?: string | null,
  fallback?: string,
): string {
  const normalized = (label ?? "").replace(/\s+/gu, " ").trim() || fallback || "";
  return normalized ? `${handle} ${JSON.stringify(normalized)}` : handle;
}

export function parseHandle(raw: string): ParsedHandle | null {
  const match = HANDLE_PATTERN.exec(raw);
  if (!match?.[1] || !match[2]) return null;
  const kind = handleKindFor(match[1]);
  if (!kind) return null;
  const n = Number(match[2]);
  return Number.isSafeInteger(n) ? { kind, n, handle: raw } : null;
}

/**
 * Normalizes a model-typed handle: trims and forgives a leading `@`, case, and leading zeros
 * (`@C014` → `c14`). `c0` is not a handle.
 */
export function parseModelHandle(raw: string): ParsedHandle | null {
  const match = MODEL_HANDLE_PATTERN.exec(raw.trim());
  if (!match?.[1] || !match[2]) return null;
  const kind = handleKindFor(match[1].toLowerCase());
  if (!kind) return null;
  const n = Number(match[2]);
  return Number.isSafeInteger(n) ? { kind, n, handle: formatHandle(kind, n) } : null;
}

export function formatWorkHandle(n: number): WorkHandle {
  return formatHandle("work", n) as WorkHandle;
}

export function decodeWorkHandle(value: unknown): WorkHandle | null {
  return typeof value === "string" && parseHandle(value)?.kind === "work"
    ? (value as WorkHandle)
    : null;
}

export function formatThreadRef(kind: ThreadHandleKind, n: number): string {
  return formatHandle(kind === "subagent" ? "subagent" : "chat", n);
}

export function parseThreadRef(ref: string): { kind: ThreadHandleKind; n: number } | null {
  const parsed = parseHandle(ref);
  if (!parsed || (parsed.kind !== "chat" && parsed.kind !== "subagent")) return null;
  return { kind: parsed.kind === "subagent" ? "subagent" : "primary", n: parsed.n };
}

/**
 * Normalizes a model-typed local thread ref (`@C014` → `c14`, `@P07` → `p7`), or null when it
 * isn't a chat or subagent ref.
 */
export function normalizeThreadRef(raw: string): string | null {
  const parsed = parseModelHandle(raw);
  if (!parsed || (parsed.kind !== "chat" && parsed.kind !== "subagent")) return null;
  return parsed.handle;
}

export function formatOutsideChatHandle(slug: string, ref: string, twin?: number): string {
  return twin !== undefined && twin >= 2 ? `${slug}~${twin}/${ref}` : `${slug}/${ref}`;
}

/**
 * Normalizes a model-typed outside chat handle (`@Ashen-Vale/C014` → `ashen-vale/c14`,
 * `@Ashen-Vale~2/C014` → `ashen-vale~2/c14`) as a whole string for lookup in `outside_handles`,
 * or null when it isn't one. Retired `a3f2:c14` / `chat-14` forms and UUIDs never normalize.
 */
export function normalizeOutsideChatHandle(raw: string): string | null {
  const match = OUTSIDE_CHAT_HANDLE_PATTERN.exec(raw.trim());
  if (!match?.[1] || !match[3] || !match[4]) return null;
  const slug = match[1].toLowerCase();
  if (isUuid(slug)) return null;
  const ref = `${match[3].toLowerCase()}${match[4]}`;
  if (!parseThreadRef(ref)) return null;
  return `${slug}${match[2] ?? ""}/${ref}`;
}

export type HandleToken =
  | { kind: "handle"; handle: ParsedHandle }
  | { kind: "unknown-letter"; token: string }
  | { kind: "uppercase"; token: string; lower: string }
  | { kind: "leading-zero"; token: string }
  | { kind: "name"; token: string };

export function classifyHandleToken(token: string): HandleToken {
  const handle = parseHandle(token);
  if (handle) return { kind: "handle", handle };
  if (HANDLE_PATTERN.test(token)) return { kind: "unknown-letter", token };
  if (ANY_CASE_HANDLE_PATTERN.test(token))
    return { kind: "uppercase", token, lower: token.toLowerCase() };
  if (LEADING_ZERO_PATTERN.test(token)) return { kind: "leading-zero", token };
  return { kind: "name", token };
}
