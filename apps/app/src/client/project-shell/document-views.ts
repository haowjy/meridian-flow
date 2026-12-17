import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { cachedWorkDrafts } from "../query/draft-commands";
import { cachedOwnerDrafts } from "../query/useOwnerDrafts";
import { browserRecord, isRecord } from "../storage/browser-record";

export type DraftPin = { draftId: string; itemKey: string };

type DocumentView = { version: "draft"; pin: DraftPin } | { version: "live"; pin?: never };

type DocumentViewChoice = { pin: DraftPin } | { version: "live" } | null;

type Views = Readonly<Record<string, DocumentView>>;
const EMPTY: Views = {};

const recordKey = (accountId: string, projectId: string) => `${accountId}:${projectId}`;
const cache = new Map<string, Views>();
const listeners = new Map<string, Set<() => void>>();

function parsePin(value: unknown): DraftPin | undefined {
  if (!isRecord(value)) return undefined;
  const { draftId, itemKey } = value;
  if (typeof draftId !== "string" || typeof itemKey !== "string") return undefined;
  return { draftId, itemKey };
}

function parseViews(value: unknown): Views | undefined {
  if (!isRecord(value)) return undefined;
  const views: Record<string, DocumentView> = {};
  for (const [documentId, raw] of Object.entries(value)) {
    if (!isRecord(raw)) continue;
    if (raw.version === "live") views[documentId] = { version: "live" };
    else if (raw.version === "draft") {
      const pin = parsePin(raw.pin);
      if (pin) views[documentId] = { version: "draft", pin };
    }
  }
  return views;
}

function record(accountId: string, projectId: string) {
  return browserRecord<Views>(
    "session",
    {
      key: `meridian:document-views:v1:${accountId}:${projectId}`,
      version: 1,
      accountId,
      scope: projectId,
    },
    parseViews,
  );
}

function read(accountId: string, projectId: string): Views {
  const key = recordKey(accountId, projectId);
  let views = cache.get(key);
  if (!views) {
    views = record(accountId, projectId).read() ?? EMPTY;
    cache.set(key, views);
  }
  return views;
}

function write(accountId: string, projectId: string, next: Views): void {
  const key = recordKey(accountId, projectId);
  cache.set(key, next);
  record(accountId, projectId).write(Object.keys(next).length ? next : undefined);
  for (const listener of listeners.get(key) ?? []) listener();
}

function samePin(a: DraftPin | undefined, b: DraftPin | undefined): boolean {
  return a?.draftId === b?.draftId && a?.itemKey === b?.itemKey;
}

export function readDocumentView(
  accountId: string,
  projectId: string,
  documentId: string,
): DocumentView | undefined {
  return read(accountId, projectId)[documentId];
}

export function setDocumentView(
  accountId: string,
  projectId: string,
  documentId: string,
  choice: DocumentViewChoice,
): void {
  const views = read(accountId, projectId);
  const current = views[documentId];
  const next: DocumentView | null =
    choice && ("pin" in choice ? { version: "draft", ...choice } : choice);
  if (next?.version === current?.version && samePin(next?.pin, current?.pin)) return;
  const { [documentId]: _old, ...rest } = views;
  write(accountId, projectId, next ? { ...rest, [documentId]: next } : rest);
}

/** Keeps pins on the entered Work's drafts (`draftId` and every draft of it in the cache). */
export function enterScope(
  queryClient: QueryClient,
  accountId: string,
  projectId: string,
  scope: { workId: string; draftId: string } | null,
): void {
  const views = read(accountId, projectId);
  const kept = new Set<string>(
    scope
      ? [
          scope.draftId,
          ...(cachedWorkDrafts(queryClient, projectId, scope.workId) ?? []).map(
            (draft) => draft.id,
          ),
        ]
      : [],
  );
  let changed = false;
  const next: Record<string, DocumentView> = {};
  for (const [documentId, view] of Object.entries(views)) {
    const { pin } = view;
    const onScope = pin !== undefined && kept.has(pin.draftId);
    const created =
      pin !== undefined &&
      (cachedOwnerDrafts(queryClient, projectId, pin.draftId) ?? []).some(
        (row) => row.itemKey === pin.itemKey && row.isNew,
      );
    if (!onScope && !created) changed = true;
    else next[documentId] = view;
  }
  if (changed) write(accountId, projectId, next);
}

export function followSidebarVersion(
  accountId: string,
  projectId: string,
  draftId: string | null,
): void {
  const views = read(accountId, projectId);
  const entries = Object.entries(views);
  const next = entries.filter(([, view]) => view.pin && view.pin.draftId !== draftId);
  if (entries.length !== next.length) write(accountId, projectId, Object.fromEntries(next));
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

export function useDocumentViews(accountId: string, projectId: string): Views {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => read(accountId, projectId),
    () => EMPTY,
  );
}

export function useDocumentView(
  accountId: string,
  projectId: string,
  documentId: string | null,
): DocumentView | undefined {
  return useSyncExternalStore(
    (listener) => subscribe(accountId, projectId, listener),
    () => (documentId ? readDocumentView(accountId, projectId, documentId) : undefined),
    () => undefined,
  );
}
