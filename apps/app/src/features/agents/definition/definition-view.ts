import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { browserRecord } from "@/client/storage/browser-record";
import type { FrontmatterFold } from "@/core/editor/extensions/frontmatter-fold";
import { loadedMars } from "@/lib/mars-schema";
import {
  type DefinitionKind,
  type DefinitionReading,
  definitionPath,
  isReadableReading,
  type ReadableDefinitionReading,
  readDefinition,
} from "./definition-reading";

export type DefinitionViewPreference = "fields" | "source";

const DEFAULT_PREFERENCE: DefinitionViewPreference = "fields";
const prefCache = new Map<string, DefinitionViewPreference>();
const prefListeners = new Map<string, Set<() => void>>();

function parsePreference(value: unknown): DefinitionViewPreference | undefined {
  return value === "fields" || value === "source" ? value : undefined;
}

function preferenceRecord(accountId: string) {
  return browserRecord<DefinitionViewPreference>(
    "local",
    {
      key: `meridian:definition-view-preference:v1:${accountId}`,
      version: 1,
      accountId,
    },
    parsePreference,
  );
}

export function readDefinitionViewPreference(accountId: string): DefinitionViewPreference {
  let cached = prefCache.get(accountId);
  if (!cached) {
    cached = preferenceRecord(accountId).read() ?? DEFAULT_PREFERENCE;
    prefCache.set(accountId, cached);
  }
  return cached;
}

export function setDefinitionViewPreference(
  accountId: string,
  value: DefinitionViewPreference,
): void {
  if (readDefinitionViewPreference(accountId) === value) return;
  prefCache.set(accountId, value);
  preferenceRecord(accountId).write(value === DEFAULT_PREFERENCE ? undefined : value);
  for (const listener of prefListeners.get(accountId) ?? []) listener();
}

export function useDefinitionViewPreference(accountId: string): DefinitionViewPreference {
  const subscribe = useCallback(
    (listener: () => void) => {
      const set = prefListeners.get(accountId) ?? new Set();
      set.add(listener);
      prefListeners.set(accountId, set);
      return () => {
        set.delete(listener);
      };
    },
    [accountId],
  );
  return useSyncExternalStore(
    subscribe,
    () => readDefinitionViewPreference(accountId),
    () => DEFAULT_PREFERENCE,
  );
}

const UNREADABLE_FENCE_CODES = new Set([
  "frontmatter.missing",
  "frontmatter.unclosed",
  "frontmatter.too-large",
  "frontmatter.too-deep",
]);

export function isYamlOnlyUnreadable(reading: DefinitionReading): boolean {
  let hasYamlError = false;
  for (const { code, severity } of reading.diagnostics) {
    if (severity !== "error") continue;
    if (UNREADABLE_FENCE_CODES.has(code)) return false;
    if (code.startsWith("yaml.")) hasYamlError = true;
  }
  return hasYamlError;
}

export function safeFoldOffset(text: string, bodyStart: number | null): number | null {
  if (
    bodyStart === null ||
    !Number.isInteger(bodyStart) ||
    bodyStart <= 0 ||
    bodyStart > text.length
  )
    return null;
  // A closing fence at EOF without a trailing newline cannot be folded safely:
  // typing at the end would append directly onto the `---` fence line.
  if (bodyStart === text.length && text[bodyStart - 1] !== "\n") return null;
  return bodyStart;
}

export type UnreadableNoticeInfo = {
  code: string;
  detail: string;
  missingFrontmatter: boolean;
};

export function unreadableNoticeOf(reading: DefinitionReading | null): UnreadableNoticeInfo | null {
  if (!reading) return null;
  const diagnostic = reading.diagnostics.find(
    ({ code, severity }) =>
      severity === "error" && (code.startsWith("yaml.") || UNREADABLE_FENCE_CODES.has(code)),
  );
  if (!diagnostic) return null;
  const detail = diagnostic.code.startsWith("yaml.")
    ? diagnostic.message.replace(/\bline (\d+)\b/g, (_, line) => `line ${Number(line) + 1}`)
    : diagnostic.message;
  return {
    code: diagnostic.code,
    detail,
    missingFrontmatter: diagnostic.code === "frontmatter.missing",
  };
}

export type DefinitionViewState =
  | { kind: "pending" }
  | { kind: "fields"; reading: ReadableDefinitionReading }
  | { kind: "fields-held"; reading: ReadableDefinitionReading; current: DefinitionReading }
  | { kind: "source" }
  | { kind: "source-on-open" };

export function nextDefinitionViewState(
  prev: DefinitionViewState,
  text: string,
  reading: DefinitionReading | null,
  preference: DefinitionViewPreference,
): DefinitionViewState {
  switch (prev.kind) {
    case "pending": {
      if (!text || !reading) return prev;
      if (preference === "source") return { kind: "source" };
      if (isReadableReading(reading)) return { kind: "fields", reading };
      return { kind: "source-on-open" };
    }
    case "fields": {
      if (!reading) return prev;
      if (isReadableReading(reading)) {
        return reading === prev.reading ? prev : { kind: "fields", reading };
      }
      return { kind: "fields-held", reading: prev.reading, current: reading };
    }
    case "fields-held": {
      if (!reading) return prev;
      if (isReadableReading(reading)) return { kind: "fields", reading };
      return reading === prev.current
        ? prev
        : { kind: "fields-held", reading: prev.reading, current: reading };
    }
    case "source":
    case "source-on-open":
      return prev;
  }
}

export function useDefinitionView({
  accountId,
  documentKey,
  kind,
  slug,
  text,
  reading,
  inReview,
}: {
  accountId: string;
  documentKey: string;
  kind: DefinitionKind;
  slug: string;
  text: string;
  reading: DefinitionReading | null;
  inReview: boolean;
}) {
  const preference = useDefinitionViewPreference(accountId);
  const [rawState, setRawState] = useState<DefinitionViewState>({ kind: "pending" });
  const prevDocKeyRef = useRef(documentKey);

  // Reset to Pending when switching to a different document.
  const baseState: DefinitionViewState =
    prevDocKeyRef.current === documentKey ? rawState : { kind: "pending" };
  const state = nextDefinitionViewState(baseState, text, reading, preference);

  useEffect(() => {
    prevDocKeyRef.current = documentKey;
    if (state !== rawState) setRawState(state);
  }, [documentKey, rawState, state]);

  const readable = isReadableReading(reading);

  const selectView = useCallback(
    (target: DefinitionViewPreference) => {
      if (target === "fields") {
        if (!isReadableReading(reading)) return;
        setDefinitionViewPreference(accountId, "fields");
        setRawState({ kind: "fields", reading });
      } else {
        setDefinitionViewPreference(accountId, "source");
        setRawState({ kind: "source" });
      }
    },
    [accountId, reading],
  );

  const showSource = useCallback(() => {
    setRawState({ kind: "source" });
  }, []);

  const enterFieldsIfReadable = useCallback((nextReading: DefinitionReading | null) => {
    if (isReadableReading(nextReading)) {
      setRawState({ kind: "fields", reading: nextReading });
    }
  }, []);

  const effectiveKind = inReview ? "source" : state.kind;
  const shouldFold = effectiveKind === "fields" || effectiveKind === "fields-held";
  const path = definitionPath(kind, slug);

  const fold = useCallback<FrontmatterFold>(
    (docText, mappedPrevious) => {
      const mars = loadedMars();
      if (!mars) return null;
      const current = readDefinition(mars, path, docText);
      if (isReadableReading(current)) return safeFoldOffset(docText, current.bodyStart);
      if (isYamlOnlyUnreadable(current)) return safeFoldOffset(docText, mappedPrevious);
      return null;
    },
    [path],
  );

  return {
    state,
    effectiveKind,
    preference,
    readable,
    fold: shouldFold ? fold : null,
    selectView,
    showSource,
    enterFieldsIfReadable,
  };
}
