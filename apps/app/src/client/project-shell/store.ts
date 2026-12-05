import { useMemo, useSyncExternalStore } from "react";
import { browserRecord, isRecord } from "../storage/browser-record";
import { readRememberedId, writeRememberedId } from "../tab-first-remembered-id";

export type ProjectScope = string;
export const NO_SCOPE = "none";

export type ShownDocument = {
  documentId: string;
  workId?: string;
  review?: string;
  changeId?: string;
};

const MAX_SIDE_DOCUMENT_HISTORY = 50;

export type SideDocumentHistory = Readonly<{
  entries: readonly ShownDocument[];
  index: number;
  showing: boolean;
}>;

const EMPTY_SIDE_HISTORY: SideDocumentHistory = { entries: [], index: -1, showing: false };

function parseShownDocument(value: unknown): ShownDocument | undefined {
  if (!isRecord(value) || typeof value.documentId !== "string" || !value.documentId)
    return undefined;
  const workId = typeof value.workId === "string" && value.workId ? value.workId : undefined;
  const review = typeof value.review === "string" && value.review ? value.review : undefined;
  const changeId =
    review && typeof value.changeId === "string" && value.changeId ? value.changeId : undefined;
  return {
    documentId: value.documentId,
    ...(workId ? { workId } : {}),
    ...(review ? { review } : {}),
    ...(changeId ? { changeId } : {}),
  };
}

function parseSideDocumentHistory(value: unknown): SideDocumentHistory | undefined {
  if (!isRecord(value) || !Array.isArray(value.entries)) return undefined;
  const entries: ShownDocument[] = [];
  for (const raw of value.entries) {
    const parsed = parseShownDocument(raw);
    if (parsed) entries.push(parsed);
  }
  const trimmed =
    entries.length > MAX_SIDE_DOCUMENT_HISTORY
      ? entries.slice(entries.length - MAX_SIDE_DOCUMENT_HISTORY)
      : entries;
  if (trimmed.length === 0) return EMPTY_SIDE_HISTORY;
  const rawIndex =
    typeof value.index === "number" && Number.isInteger(value.index) ? value.index : -1;
  const offset = entries.length - trimmed.length;
  const index = Math.max(0, Math.min(rawIndex - offset, trimmed.length - 1));
  const showing = typeof value.showing === "boolean" ? value.showing : true;
  return { entries: trimmed, index, showing };
}

function sideDocumentHistoryRecord(accountId: string, projectId: string) {
  return browserRecord<SideDocumentHistory>(
    "session",
    {
      key: `meridian:side-document-history:v1:${accountId}:${projectId}`,
      version: 1,
      accountId,
      scope: projectId,
    },
    parseSideDocumentHistory,
  );
}

const sideDocumentHistoryCache = new Map<string, SideDocumentHistory>();

function currentDocumentOf(history: SideDocumentHistory): ShownDocument | null {
  return history.showing && history.index >= 0 ? (history.entries[history.index] ?? null) : null;
}

function sameShownDocument(a: ShownDocument | null, b: ShownDocument | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.documentId === b.documentId &&
    a.workId === b.workId &&
    a.review === b.review &&
    a.changeId === b.changeId
  );
}

function readSideDocumentHistory(accountId: string, projectId: string): SideDocumentHistory {
  const key = recordKey(accountId, projectId);
  const cached = sideDocumentHistoryCache.get(key);
  if (cached) return cached;
  const stored = sideDocumentHistoryRecord(accountId, projectId).read();
  if (stored) {
    sideDocumentHistoryCache.set(key, stored);
    return stored;
  }
  const seeded = decodeDocument(readRememberedId("document", accountId, projectId));
  const initial: SideDocumentHistory = seeded
    ? { entries: [seeded], index: 0, showing: true }
    : EMPTY_SIDE_HISTORY;
  sideDocumentHistoryCache.set(key, initial);
  return initial;
}

function writeSideDocumentHistory(
  accountId: string,
  projectId: string,
  next: SideDocumentHistory,
): void {
  const key = recordKey(accountId, projectId);
  sideDocumentHistoryCache.set(key, next);
  sideDocumentHistoryRecord(accountId, projectId).write(next.entries.length > 0 ? next : undefined);
  const current = currentDocumentOf(next);
  writeRememberedId("document", accountId, projectId, current ? encodeDocument(current) : null);
  notify(accountId, projectId);
}

function encodeDocument(document: ShownDocument): string {
  const query = new URLSearchParams();
  if (document.workId) query.set("work", document.workId);
  if (document.review) query.set("review", document.review);
  if (document.review && document.changeId) query.set("change", document.changeId);
  const rest = query.toString();
  return rest ? `${document.documentId}?${rest}` : document.documentId;
}

function decodeDocument(stored: string | null): ShownDocument | null {
  if (!stored) return null;
  const at = stored.indexOf("?");
  const documentId = at < 0 ? stored : stored.slice(0, at);
  if (!documentId) return null;
  const query = new URLSearchParams(at < 0 ? "" : stored.slice(at + 1));
  const workId = query.get("work");
  const review = query.get("review");
  const changeId = review ? query.get("change") : null;
  return {
    documentId,
    ...(workId ? { workId } : {}),
    ...(review ? { review } : {}),
    ...(changeId ? { changeId } : {}),
  };
}

const listeners = new Map<string, Set<() => void>>();
const recordKey = (accountId: string, projectId: string) => `${accountId}:${projectId}`;

function notify(accountId: string, projectId: string) {
  for (const listener of listeners.get(recordKey(accountId, projectId)) ?? []) listener();
}

export function readProjectScope(accountId: string, projectId: string): ProjectScope {
  return readRememberedId("work", accountId, projectId) ?? NO_SCOPE;
}

export function writeProjectScope(accountId: string, projectId: string, scope: ProjectScope): void {
  if (readProjectScope(accountId, projectId) === scope) return;
  writeRememberedId("work", accountId, projectId, scope);
  notify(accountId, projectId);
}

export type TreeVersionChoice = "live" | "draft";

export function readTreeVersionChoice(accountId: string, projectId: string): TreeVersionChoice {
  return readRememberedId("tree-version", accountId, projectId) === "draft" ? "draft" : "live";
}

export function writeTreeVersionChoice(
  accountId: string,
  projectId: string,
  choice: TreeVersionChoice,
): void {
  if (readTreeVersionChoice(accountId, projectId) === choice) return;
  writeRememberedId("tree-version", accountId, projectId, choice === "draft" ? choice : null);
  notify(accountId, projectId);
}

export const TREE_TABS = ["space", "attached", "personal", "agents"] as const;
export type TreeTab = (typeof TREE_TABS)[number];
const SIDEBAR_SECTIONS = ["chat", ...TREE_TABS, "scratch", "unfiled", "trash"] as const;
export type SidebarSection = (typeof SIDEBAR_SECTIONS)[number];

function readSidebarSection(accountId: string, projectId: string): SidebarSection {
  const stored = readRememberedId("sidebar-section", accountId, projectId);
  return SIDEBAR_SECTIONS.find((section) => section === stored) ?? "chat";
}

export function writeSidebarSection(
  accountId: string,
  projectId: string,
  section: SidebarSection,
): void {
  if (readSidebarSection(accountId, projectId) === section) return;
  writeRememberedId("sidebar-section", accountId, projectId, section);
  notify(accountId, projectId);
}

export function useSidebarSection(accountId: string, projectId: string): SidebarSection {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readSidebarSection(accountId, projectId),
    () => "chat",
  );
}

export type ShownWorkDraft = { workId: string; draftId: string };

function decodeWorkDraft(stored: string | null): ShownWorkDraft | null {
  const at = stored?.indexOf(":") ?? -1;
  if (!stored || at < 1) return null;
  return { workId: stored.slice(0, at), draftId: stored.slice(at + 1) };
}

export function writeShownWorkDraft(
  accountId: string,
  projectId: string,
  shown: ShownWorkDraft | null,
): void {
  const next = shown ? `${shown.workId}:${shown.draftId}` : null;
  if (readRememberedId("work-draft", accountId, projectId) === next) return;
  writeRememberedId("work-draft", accountId, projectId, next);
  notify(accountId, projectId);
}

export function writeLastShownDocument(
  accountId: string,
  projectId: string,
  document: ShownDocument | null,
): void {
  const state = readSideDocumentHistory(accountId, projectId);
  if (!document) {
    if (state.entries.length === 0 && !state.showing) return;
    writeSideDocumentHistory(accountId, projectId, EMPTY_SIDE_HISTORY);
    return;
  }
  const current = currentDocumentOf(state);
  if (current && current.documentId === document.documentId) {
    if (sameShownDocument(current, document)) return;
    const entries = state.entries.map((entry, i) => (i === state.index ? document : entry));
    writeSideDocumentHistory(accountId, projectId, {
      entries,
      index: state.index,
      showing: true,
    });
    return;
  }
  writeSideDocumentHistory(accountId, projectId, {
    entries: [document],
    index: 0,
    showing: true,
  });
}

export function navigateSideDocument(
  accountId: string,
  projectId: string,
  document: ShownDocument,
): void {
  const state = readSideDocumentHistory(accountId, projectId);
  const at = state.index >= 0 ? (state.entries[state.index] ?? null) : null;
  if (at && at.documentId === document.documentId) {
    if (state.showing && sameShownDocument(at, document)) return;
    const entries = sameShownDocument(at, document)
      ? state.entries
      : state.entries.map((entry, i) => (i === state.index ? document : entry));
    writeSideDocumentHistory(accountId, projectId, {
      entries,
      index: state.index,
      showing: true,
    });
    return;
  }
  const kept = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
  const appended = [...kept, document];
  const entries =
    appended.length > MAX_SIDE_DOCUMENT_HISTORY
      ? appended.slice(appended.length - MAX_SIDE_DOCUMENT_HISTORY)
      : appended;
  writeSideDocumentHistory(accountId, projectId, {
    entries,
    index: entries.length - 1,
    showing: true,
  });
}

export function hideSideDocument(accountId: string, projectId: string): void {
  const state = readSideDocumentHistory(accountId, projectId);
  if (!state.showing) return;
  writeSideDocumentHistory(accountId, projectId, {
    entries: state.entries,
    index: state.index,
    showing: false,
  });
}

export function goBackSideDocument(accountId: string, projectId: string): void {
  const state = readSideDocumentHistory(accountId, projectId);
  if (!state.showing || state.index <= 0) return;
  writeSideDocumentHistory(accountId, projectId, {
    entries: state.entries,
    index: state.index - 1,
    showing: true,
  });
}

export function goForwardSideDocument(accountId: string, projectId: string): void {
  const state = readSideDocumentHistory(accountId, projectId);
  if (!state.showing || state.index < 0 || state.index >= state.entries.length - 1) return;
  writeSideDocumentHistory(accountId, projectId, {
    entries: state.entries,
    index: state.index + 1,
    showing: true,
  });
}

export function readLastShownChat(accountId: string, projectId: string): string | null {
  return readRememberedId("chat", accountId, projectId);
}

export function writeLastShownChat(
  accountId: string,
  projectId: string,
  chatId: string | null,
): void {
  if (readLastShownChat(accountId, projectId) === chatId) return;
  writeRememberedId("chat", accountId, projectId, chatId);
  notify(accountId, projectId);
}

function subscribe(accountId: string, projectId: string, listener: () => void) {
  const key = recordKey(accountId, projectId);
  const set = listeners.get(key) ?? new Set();
  set.add(listener);
  listeners.set(key, set);
  return () => {
    set.delete(listener);
  };
}

export function useProjectScope(accountId: string, projectId: string): ProjectScope {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readProjectScope(accountId, projectId),
    () => NO_SCOPE,
  );
}

export function useTreeVersionChoice(accountId: string, projectId: string): TreeVersionChoice {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readTreeVersionChoice(accountId, projectId),
    () => "live",
  );
}

export function useShownWorkDraft(accountId: string, projectId: string): ShownWorkDraft | null {
  const stored = useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readRememberedId("work-draft", accountId, projectId),
    () => null,
  );
  return useMemo(() => decodeWorkDraft(stored), [stored]);
}

export function useLastShownDocument(accountId: string, projectId: string): ShownDocument | null {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => currentDocumentOf(readSideDocumentHistory(accountId, projectId)),
    () => null,
  );
}

export function useSideDocumentHistory(
  accountId: string,
  projectId: string,
): { canGoBack: boolean; canGoForward: boolean } {
  const history = useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readSideDocumentHistory(accountId, projectId),
    () => EMPTY_SIDE_HISTORY,
  );
  return {
    canGoBack: history.showing && history.index > 0,
    canGoForward:
      history.showing && history.index >= 0 && history.index < history.entries.length - 1,
  };
}

export function useLastShownChat(accountId: string, projectId: string): string | null {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readLastShownChat(accountId, projectId),
    () => null,
  );
}
