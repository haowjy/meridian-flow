import { isProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { useSyncExternalStore } from "react";
import { browserRecord, isRecord } from "../storage/browser-record";
import type { OpenDocument } from "../stores";

export type MainTab =
  | { kind: "document"; document: OpenDocument; opener?: string }
  | { kind: "chat"; chatId: string };

export type MainTabKind = MainTab["kind"];

export type TabOf<K extends MainTabKind> = Extract<MainTab, { kind: K }>;

export type Lane<K extends MainTabKind = MainTabKind> = Readonly<{
  tabs: readonly TabOf<K>[];
  selected: string | null;
}>;

export type ForwardTarget = Readonly<{
  tab: TabOf<"document">;
  index: number;
}>;

export type MainTabs = Readonly<{ [K in MainTabKind]: Lane<K> }>;

const EMPTY_LANE = { tabs: [], selected: null } as const;
const EMPTY: MainTabs = { document: EMPTY_LANE, chat: EMPTY_LANE };

export function documentTabKey(documentId: string): string {
  return `document:${documentId}`;
}

export function mainTabKey(tab: MainTab): string {
  return tab.kind === "document" ? documentTabKey(tab.document.documentId) : `chat:${tab.chatId}`;
}

function parseDocument(value: unknown): OpenDocument | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, documentId, name } = value;
  if (typeof documentId !== "string" || typeof name !== "string") return undefined;
  // A tab stored before a node's handle became its document id carries `resourceHandle`: dropped.
  const { resourceHandle: _handle, ...stored } = value;
  if (kind === "new") return stored as OpenDocument;
  if (kind !== "tracked" && kind !== "viewer") return undefined;
  if (!isProjectContextTreeScheme(value.scheme) || typeof value.path !== "string") return undefined;
  return stored as OpenDocument;
}

function parseLane<K extends MainTabKind>(
  value: unknown,
  kind: K,
  parseTab: (raw: Record<string, unknown>) => TabOf<K> | undefined,
): Lane<K> {
  if (!isRecord(value) || !Array.isArray(value.tabs)) return EMPTY_LANE;
  const tabs: TabOf<K>[] = [];
  const seen = new Set<string>();
  for (const raw of value.tabs) {
    if (!isRecord(raw) || raw.kind !== kind) continue;
    const tab = parseTab(raw);
    if (!tab || seen.has(mainTabKey(tab))) continue;
    seen.add(mainTabKey(tab));
    tabs.push(tab);
  }
  const selected =
    typeof value.selected === "string" && tabs.some((tab) => mainTabKey(tab) === value.selected)
      ? value.selected
      : null;
  return { tabs, selected };
}

function parseTabs(value: unknown): MainTabs | undefined {
  if (!isRecord(value)) return undefined;
  return {
    document: parseLane(value.document, "document", (raw) => {
      const document = parseDocument(raw.document);
      if (!document) return undefined;
      return typeof raw.opener === "string"
        ? { kind: "document", document, opener: raw.opener }
        : { kind: "document", document };
    }),
    chat: parseLane(value.chat, "chat", (raw) =>
      typeof raw.chatId === "string" ? { kind: "chat", chatId: raw.chatId } : undefined,
    ),
  };
}

function record(accountId: string, projectId: string) {
  return browserRecord<MainTabs>(
    "session",
    {
      key: `meridian:main-tabs:v2:${accountId}:${projectId}`,
      version: 2,
      accountId,
      scope: projectId,
    },
    parseTabs,
  );
}

const recordKey = (accountId: string, projectId: string) => `${accountId}:${projectId}`;
const cache = new Map<string, MainTabs>();
const listeners = new Map<string, Set<() => void>>();
const forwardTargets = new Map<string, ForwardTarget>();

function notify(accountId: string, projectId: string): void {
  for (const listener of listeners.get(recordKey(accountId, projectId)) ?? []) listener();
}

export function readMainTabs(accountId: string, projectId: string): MainTabs {
  const key = recordKey(accountId, projectId);
  let tabs = cache.get(key);
  if (!tabs) {
    tabs = record(accountId, projectId).read() ?? EMPTY;
    cache.set(key, tabs);
  }
  return tabs;
}

export function readMainTabForward(accountId: string, projectId: string): ForwardTarget | null {
  return forwardTargets.get(recordKey(accountId, projectId)) ?? null;
}

export function clearMainTabForward(accountId: string, projectId: string): void {
  if (forwardTargets.delete(recordKey(accountId, projectId))) notify(accountId, projectId);
}

function write(accountId: string, projectId: string, next: MainTabs): void {
  const key = recordKey(accountId, projectId);
  cache.set(key, next);
  record(accountId, projectId).write(
    next.document.tabs.length > 0 || next.chat.tabs.length > 0 ? next : undefined,
  );
  notify(accountId, projectId);
}

function writeLane<K extends MainTabKind>(
  accountId: string,
  projectId: string,
  kind: K,
  lane: Lane<K>,
  forward?: "keep" | ForwardTarget,
): void {
  if (kind === "document") {
    const key = recordKey(accountId, projectId);
    if (forward === undefined) forwardTargets.delete(key);
    else if (forward !== "keep") forwardTargets.set(key, forward);
  }
  write(accountId, projectId, { ...readMainTabs(accountId, projectId), [kind]: lane });
}

function openerOf(tab: MainTab): string | undefined {
  return tab.kind === "document" ? tab.opener : undefined;
}

function withOpener<T extends MainTab>(tab: T, opener: string | undefined): T {
  if (tab.kind !== "document") return tab;
  if (opener) return { kind: "document", document: tab.document, opener } as T;
  const { opener: _dropped, ...rest } = tab;
  return rest as T;
}

function clearRemovedOpeners<T extends MainTab>(
  tabs: readonly T[],
  removed: ReadonlySet<string>,
): readonly T[] {
  let changed = false;
  const next = tabs.map((tab) => {
    const opener = openerOf(tab);
    if (!opener || !removed.has(opener)) return tab;
    changed = true;
    return withOpener(tab, undefined);
  });
  return changed ? next : tabs;
}

function isDescendantOf(tabs: readonly MainTab[], tab: MainTab, ancestorKey: string): boolean {
  let current = openerOf(tab);
  for (let steps = 0; current && steps < tabs.length; steps += 1) {
    if (current === ancestorKey) return true;
    const parent = tabs.find((member) => mainTabKey(member) === current);
    current = parent ? openerOf(parent) : undefined;
  }
  return false;
}

export function arriveMainTab(
  accountId: string,
  projectId: string,
  tab: MainTab,
  options?: { opener?: string },
): void {
  const current: Lane = readMainTabs(accountId, projectId)[tab.kind];
  const key = mainTabKey(tab);
  const at = current.tabs.findIndex((member) => mainTabKey(member) === key);
  if (at >= 0) {
    const tabs = refreshed(current.tabs, at, tab);
    const unchangedSelection = current.selected === key;
    if (tabs === current.tabs && unchangedSelection) return;
    writeLane(
      accountId,
      projectId,
      tab.kind,
      { tabs, selected: key },
      unchangedSelection ? "keep" : undefined,
    );
    return;
  }
  const openerKey =
    tab.kind === "document" && options?.opener && options.opener !== key
      ? options.opener
      : undefined;
  const openerExists =
    openerKey !== undefined && current.tabs.some((member) => mainTabKey(member) === openerKey);
  const inserted = openerExists ? withOpener(tab, openerKey) : tab;
  const after = current.tabs.findIndex((member) => mainTabKey(member) === current.selected);
  const tabs = [...current.tabs];
  tabs.splice(after >= 0 ? after + 1 : tabs.length, 0, inserted);
  writeLane(accountId, projectId, tab.kind, { tabs, selected: key });
}

export function openBackgroundMainTab(
  accountId: string,
  projectId: string,
  tab: TabOf<"document">,
  openerKey?: string,
): void {
  const current = readMainTabs(accountId, projectId).document;
  const key = mainTabKey(tab);
  const at = current.tabs.findIndex((member) => mainTabKey(member) === key);
  if (at >= 0) {
    const tabs = refreshed(current.tabs, at, tab);
    if (tabs !== current.tabs) writeLane(accountId, projectId, "document", { ...current, tabs });
    else clearMainTabForward(accountId, projectId);
    return;
  }
  const anchorKey = openerKey ?? current.selected ?? undefined;
  const anchorIndex = anchorKey
    ? current.tabs.findIndex((member) => mainTabKey(member) === anchorKey)
    : -1;
  let insertAt = anchorIndex >= 0 ? anchorIndex + 1 : current.tabs.length;
  if (anchorIndex >= 0 && anchorKey) {
    while (insertAt < current.tabs.length) {
      const candidate = current.tabs[insertAt];
      if (!candidate || !isDescendantOf(current.tabs, candidate, anchorKey)) break;
      insertAt += 1;
    }
  }
  const inserted =
    anchorIndex >= 0 && openerKey && openerKey !== key ? withOpener(tab, openerKey) : tab;
  const tabs = [...current.tabs];
  tabs.splice(insertAt, 0, inserted);
  writeLane(accountId, projectId, "document", { tabs, selected: current.selected });
}

export function refreshMainTab(accountId: string, projectId: string, tab: MainTab): void {
  const current: Lane = readMainTabs(accountId, projectId)[tab.kind];
  const at = current.tabs.findIndex((member) => mainTabKey(member) === mainTabKey(tab));
  if (at < 0) return;
  const tabs = refreshed(current.tabs, at, tab);
  if (tabs !== current.tabs)
    writeLane(accountId, projectId, tab.kind, { ...current, tabs }, "keep");
}

function refreshed<T extends MainTab>(tabs: readonly T[], at: number, tab: T): readonly T[] {
  const next = withOpener(tab, openerOf(tabs[at] as T));
  return JSON.stringify(tabs[at]) === JSON.stringify(next)
    ? tabs
    : tabs.map((member, i) => (i === at ? next : member));
}

export function closeMainTab(
  accountId: string,
  projectId: string,
  kind: MainTabKind,
  key: string,
  mainKey: string | null,
  drawn: readonly MainTab[],
): MainTab | null {
  const current: Lane = readMainTabs(accountId, projectId)[kind];
  const closing = current.tabs.find((member) => mainTabKey(member) === key);
  if (!closing) return null;
  const shown = drawn.filter((member) => mainTabKey(member) !== key);
  const at = drawn.findIndex((member) => mainTabKey(member) === key);
  const openerKey = openerOf(closing);
  const openerTab = openerKey
    ? shown.find((member) => mainTabKey(member) === openerKey)
    : undefined;
  const next = key === mainKey ? (openerTab ?? shown[at] ?? shown[at - 1] ?? null) : null;
  const remaining = clearRemovedOpeners(
    current.tabs.filter((member) => mainTabKey(member) !== key),
    new Set([key]),
  );
  writeLane(accountId, projectId, kind, {
    tabs: remaining,
    selected: current.selected === key ? null : current.selected,
  });
  return next;
}

export function goBackMainTab(
  accountId: string,
  projectId: string,
  mainKey: string | null,
  drawn: readonly TabOf<"document">[],
): TabOf<"document"> | null {
  if (!mainKey) return null;
  const current = readMainTabs(accountId, projectId).document;
  const at = current.tabs.findIndex((member) => mainTabKey(member) === mainKey);
  if (at < 0) return null;
  const closing = current.tabs[at] as TabOf<"document">;
  const openerKey = closing.opener;
  if (!openerKey) return null;
  const openerTab = drawn.find((member) => mainTabKey(member) === openerKey);
  if (!openerTab) return null;
  const remaining = clearRemovedOpeners(
    current.tabs.filter((member) => mainTabKey(member) !== mainKey),
    new Set([mainKey]),
  );
  writeLane(
    accountId,
    projectId,
    "document",
    { tabs: remaining, selected: openerKey },
    { tab: closing, index: at },
  );
  return openerTab;
}

export function goForwardMainTab(accountId: string, projectId: string): TabOf<"document"> | null {
  const entry = forwardTargets.get(recordKey(accountId, projectId));
  if (!entry) return null;
  const current = readMainTabs(accountId, projectId).document;
  const targetKey = mainTabKey(entry.tab);
  const existing = current.tabs.findIndex((member) => mainTabKey(member) === targetKey);
  if (existing >= 0) {
    writeLane(accountId, projectId, "document", { tabs: current.tabs, selected: targetKey });
    return current.tabs[existing] ?? entry.tab;
  }
  const openerKey = entry.tab.opener;
  const openerExists =
    openerKey !== undefined && current.tabs.some((member) => mainTabKey(member) === openerKey);
  const reopened = openerExists ? entry.tab : withOpener(entry.tab, undefined);
  const tabs = [...current.tabs];
  tabs.splice(Math.min(entry.index, tabs.length), 0, reopened);
  writeLane(accountId, projectId, "document", { tabs, selected: targetKey });
  return reopened;
}

export function closeAllMainTabs(accountId: string, projectId: string, kind: MainTabKind): void {
  if (readMainTabs(accountId, projectId)[kind].tabs.length > 0)
    writeLane(accountId, projectId, kind, EMPTY_LANE);
  else if (kind === "document") clearMainTabForward(accountId, projectId);
}

function dropTabs<K extends MainTabKind>(
  accountId: string,
  projectId: string,
  kind: K,
  gone: (tab: TabOf<K>) => boolean,
): void {
  const current = readMainTabs(accountId, projectId)[kind];
  const removed = new Set<string>();
  const kept: TabOf<K>[] = [];
  for (const tab of current.tabs) {
    if (gone(tab)) removed.add(mainTabKey(tab));
    else kept.push(tab);
  }
  const forward =
    kind === "document" ? forwardTargets.get(recordKey(accountId, projectId)) : undefined;
  const dropForward = forward !== undefined && gone(forward.tab as TabOf<K>);
  if (removed.size === 0) {
    if (dropForward) clearMainTabForward(accountId, projectId);
    return;
  }
  const tabs = clearRemovedOpeners(kept, removed);
  const selected = tabs.some((tab) => mainTabKey(tab) === current.selected)
    ? current.selected
    : null;
  writeLane(accountId, projectId, kind, { tabs, selected }, dropForward ? undefined : "keep");
}

export function dropMainTabDocuments(
  accountId: string,
  projectId: string,
  documentIds: readonly string[],
): void {
  dropTabs(accountId, projectId, "document", (tab) =>
    documentIds.includes(tab.document.documentId),
  );
}

export function dropMainTabChat(accountId: string, projectId: string, chatId: string): void {
  dropTabs(accountId, projectId, "chat", (tab) => tab.chatId === chatId);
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

export function useMainTabs(accountId: string, projectId: string): MainTabs {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readMainTabs(accountId, projectId),
    () => EMPTY,
  );
}

export function useMainTabForward(accountId: string, projectId: string): ForwardTarget | null {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => readMainTabForward(accountId, projectId),
    () => null,
  );
}
