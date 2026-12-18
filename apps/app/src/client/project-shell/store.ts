import { classifyFiletype, type Filetype } from "@meridian/contracts/protocol";
import { useMemo, useSyncExternalStore } from "react";
import { browserRecord, isRecord } from "../storage/browser-record";
import { readRememberedId, writeRememberedId } from "../tab-first-remembered-id";

export type ProjectScope = string;
export const NO_SCOPE = "none";

export type ShownMount = {
  alias: string;
  path: string;
  title?: string;
  filetype?: Filetype;
};

export type ShownDocument = {
  documentId: string;
  workId?: string;
  rootThreadId?: string;
  mount?: ShownMount;
  review?: true;
  changeId?: string;
};

const MAX_DOCUMENT_HISTORY = 50;

export type DocumentHistoryEntry =
  | { kind: "document"; document: ShownDocument }
  | { kind: "browse"; folderId: string | null };

export type DocumentHistory = Readonly<{
  entries: readonly DocumentHistoryEntry[];
  index: number;
}>;

const EMPTY_DOCUMENT_HISTORY: DocumentHistory = {
  entries: [{ kind: "browse", folderId: null }],
  index: 0,
};

function parseShownMount(value: unknown): ShownMount | undefined {
  if (!isRecord(value)) return undefined;
  const alias = typeof value.alias === "string" && value.alias ? value.alias : undefined;
  const path = typeof value.path === "string" && value.path ? value.path : undefined;
  if (!alias || !path) return undefined;
  const title = typeof value.title === "string" && value.title ? value.title : undefined;
  const filetype =
    typeof value.filetype === "string" && classifyFiletype(value.filetype).kind !== "unknown"
      ? (value.filetype as Filetype)
      : undefined;
  return { alias, path, ...(title ? { title } : {}), ...(filetype ? { filetype } : {}) };
}

function parseShownDocument(value: unknown): ShownDocument | undefined {
  if (!isRecord(value) || typeof value.documentId !== "string" || !value.documentId)
    return undefined;
  const workId = typeof value.workId === "string" && value.workId ? value.workId : undefined;
  const rootThreadId =
    typeof value.rootThreadId === "string" && value.rootThreadId ? value.rootThreadId : undefined;
  const mount = parseShownMount(value.mount);
  const review =
    value.review === true || (typeof value.review === "string" && value.review.length > 0)
      ? true
      : undefined;
  const changeId =
    review && typeof value.changeId === "string" && value.changeId ? value.changeId : undefined;
  return {
    documentId: value.documentId,
    ...(workId ? { workId } : {}),
    ...(rootThreadId ? { rootThreadId } : {}),
    ...(mount ? { mount } : {}),
    ...(review ? { review } : {}),
    ...(changeId ? { changeId } : {}),
  };
}

function parseHistoryEntry(value: unknown): DocumentHistoryEntry | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "browse") {
    const folderId = typeof value.folderId === "string" && value.folderId ? value.folderId : null;
    return { kind: "browse", folderId };
  }
  const rawDoc = value.kind === "document" ? value.document : value;
  const document = parseShownDocument(rawDoc);
  return document ? { kind: "document", document } : undefined;
}

function parseDocumentHistory(value: unknown): DocumentHistory | undefined {
  if (!isRecord(value) || !Array.isArray(value.entries)) return undefined;
  const entries: DocumentHistoryEntry[] = [];
  for (const raw of value.entries) {
    const parsed = parseHistoryEntry(raw);
    if (parsed) entries.push(parsed);
  }
  if (value.showing === false && entries.at(-1)?.kind !== "browse") {
    entries.push({ kind: "browse", folderId: null });
  }
  const trimmed =
    entries.length > MAX_DOCUMENT_HISTORY
      ? entries.slice(entries.length - MAX_DOCUMENT_HISTORY)
      : entries;
  if (trimmed.length === 0) return EMPTY_DOCUMENT_HISTORY;
  const rawIndex =
    typeof value.index === "number" && Number.isInteger(value.index) ? value.index : -1;
  const offset = entries.length - trimmed.length;
  const index =
    value.showing === false
      ? trimmed.length - 1
      : Math.max(0, Math.min(rawIndex - offset, trimmed.length - 1));
  return { entries: trimmed, index };
}

function documentHistoryRecord(accountId: string, projectId: string) {
  return browserRecord<DocumentHistory>(
    "session",
    {
      key: `meridian:side-document-history:v1:${accountId}:${projectId}`,
      version: 1,
      accountId,
      scope: projectId,
    },
    parseDocumentHistory,
  );
}

function documentSeedRecord(accountId: string, projectId: string) {
  return browserRecord<ShownDocument>(
    "local",
    {
      key: `meridian:side-document-seed:v1:${accountId}:${projectId}`,
      version: 1,
      accountId,
      scope: projectId,
    },
    parseShownDocument,
  );
}

const documentHistoryCache = new Map<string, DocumentHistory>();

function currentEntryOf(history: DocumentHistory): DocumentHistoryEntry | null {
  return history.index >= 0 ? (history.entries[history.index] ?? null) : null;
}

function currentDocumentOf(history: DocumentHistory): ShownDocument | null {
  const entry = currentEntryOf(history);
  return entry?.kind === "document" ? entry.document : null;
}

function currentBrowseFolderOf(history: DocumentHistory): string | null {
  const entry = currentEntryOf(history);
  return entry?.kind === "browse" ? entry.folderId : null;
}

function sameShownDocument(a: ShownDocument | null, b: ShownDocument | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.documentId === b.documentId &&
    a.workId === b.workId &&
    a.rootThreadId === b.rootThreadId &&
    a.mount?.alias === b.mount?.alias &&
    a.mount?.path === b.mount?.path &&
    a.mount?.title === b.mount?.title &&
    a.review === b.review &&
    a.changeId === b.changeId
  );
}

function readDocumentHistory(accountId: string, projectId: string): DocumentHistory {
  const key = recordKey(accountId, projectId);
  const cached = documentHistoryCache.get(key);
  if (cached) return cached;
  const stored = documentHistoryRecord(accountId, projectId).read();
  if (stored) {
    documentHistoryCache.set(key, stored);
    return stored;
  }
  const seeded = documentSeedRecord(accountId, projectId).read() ?? null;
  const initial: DocumentHistory = seeded
    ? { entries: [{ kind: "document", document: seeded }], index: 0 }
    : EMPTY_DOCUMENT_HISTORY;
  documentHistoryCache.set(key, initial);
  return initial;
}

function writeDocumentHistory(accountId: string, projectId: string, next: DocumentHistory): void {
  const key = recordKey(accountId, projectId);
  documentHistoryCache.set(key, next);
  // Forward stays in memory only; Back survives reload.
  const persisted: DocumentHistory | undefined =
    next.entries.length > 0 && next.index >= 0
      ? { entries: next.entries.slice(0, next.index + 1), index: next.index }
      : undefined;
  documentHistoryRecord(accountId, projectId).write(persisted);
  documentSeedRecord(accountId, projectId).write(currentDocumentOf(next) ?? undefined);
  notify(accountId, projectId);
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

export const TREE_TABS = ["space", "attached", "personal"] as const;
const SIDEBAR_SECTIONS = ["chat", ...TREE_TABS, "agents", "unfiled", "assets", "trash"] as const;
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

export type SourceView = "files" | "changes";

// Changes is remembered as the Work that had it open, so another Work opens on Files.
export function readSourceView(
  accountId: string,
  projectId: string,
  sourceKey: string,
  workId: string,
): SourceView {
  return readRememberedId(`source-view:${sourceKey}`, accountId, projectId) === workId
    ? "changes"
    : "files";
}

export function writeSourceView(
  accountId: string,
  projectId: string,
  sourceKey: string,
  view: SourceView,
  workId: string | null,
): void {
  const next = view === "changes" ? workId : null;
  if (readRememberedId(`source-view:${sourceKey}`, accountId, projectId) === next) return;
  writeRememberedId(`source-view:${sourceKey}`, accountId, projectId, next);
  notify(accountId, projectId);
}

export function useSourceView(
  accountId: string,
  projectId: string,
  sourceKey: string,
  workId: string,
): SourceView {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readSourceView(accountId, projectId, sourceKey, workId),
    () => "files",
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

function appendHistoryEntry(
  accountId: string,
  projectId: string,
  state: DocumentHistory,
  entry: DocumentHistoryEntry,
): void {
  const kept = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
  const appended = [...kept, entry];
  const entries =
    appended.length > MAX_DOCUMENT_HISTORY
      ? appended.slice(appended.length - MAX_DOCUMENT_HISTORY)
      : appended;
  writeDocumentHistory(accountId, projectId, { entries, index: entries.length - 1 });
}

export function navigateDocument(
  accountId: string,
  projectId: string,
  document: ShownDocument,
): void {
  const state = readDocumentHistory(accountId, projectId);
  const at = currentEntryOf(state);
  if (at?.kind === "document" && at.document.documentId === document.documentId) {
    if (sameShownDocument(at.document, document)) return;
    const entries = state.entries.map((entry, i) =>
      i === state.index ? ({ kind: "document", document } as const) : entry,
    );
    writeDocumentHistory(accountId, projectId, { entries, index: state.index });
    return;
  }
  appendHistoryEntry(accountId, projectId, state, { kind: "document", document });
}

export function navigateBrowse(
  accountId: string,
  projectId: string,
  folderId: string | null,
): void {
  const state = readDocumentHistory(accountId, projectId);
  const at = currentEntryOf(state);
  if (at?.kind === "browse" && at.folderId === folderId) return;
  appendHistoryEntry(accountId, projectId, state, { kind: "browse", folderId });
}

export function landOnBrowse(accountId: string, projectId: string): void {
  const state = readDocumentHistory(accountId, projectId);
  if (currentEntryOf(state)?.kind === "browse") return;
  appendHistoryEntry(accountId, projectId, state, { kind: "browse", folderId: null });
}

export function goBackDocument(accountId: string, projectId: string): DocumentHistoryEntry | null {
  const state = readDocumentHistory(accountId, projectId);
  if (state.index <= 0) return null;
  const nextIndex = state.index - 1;
  writeDocumentHistory(accountId, projectId, { entries: state.entries, index: nextIndex });
  return state.entries[nextIndex] ?? null;
}

export function goForwardDocument(
  accountId: string,
  projectId: string,
): DocumentHistoryEntry | null {
  const state = readDocumentHistory(accountId, projectId);
  if (state.index < 0 || state.index >= state.entries.length - 1) return null;
  const nextIndex = state.index + 1;
  writeDocumentHistory(accountId, projectId, { entries: state.entries, index: nextIndex });
  return state.entries[nextIndex] ?? null;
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
    () => currentDocumentOf(readDocumentHistory(accountId, projectId)),
    () => null,
  );
}

export function useCurrentBrowseFolder(accountId: string, projectId: string): string | null {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => currentBrowseFolderOf(readDocumentHistory(accountId, projectId)),
    () => null,
  );
}

export function useDocumentHistory(
  accountId: string,
  projectId: string,
): { canGoBack: boolean; canGoForward: boolean } {
  const history = useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readDocumentHistory(accountId, projectId),
    () => EMPTY_DOCUMENT_HISTORY,
  );
  return {
    canGoBack: history.index > 0,
    canGoForward: history.index >= 0 && history.index < history.entries.length - 1,
  };
}

export function useLastShownChat(accountId: string, projectId: string): string | null {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readLastShownChat(accountId, projectId),
    () => null,
  );
}
