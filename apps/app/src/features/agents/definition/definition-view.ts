import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { browserRecord } from "@/client/storage/browser-record";
import type { SourcePrefixFold } from "@/core/editor/extensions/source-prefix-fold";
import {
  type DefinitionKind,
  type DefinitionReading,
  definitionReading,
  isBlockingDiagnostic,
  isReadableReading,
  type ReadableDefinitionReading,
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

function isYamlOnlyUnreadable(reading: DefinitionReading): boolean {
  const blocking = reading.diagnostics.filter(isBlockingDiagnostic);
  return blocking.length > 0 && blocking.every(({ code }) => code.startsWith("yaml."));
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
  const diagnostic = reading.diagnostics.find(isBlockingDiagnostic);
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
  | { kind: "fields-held"; reading: ReadableDefinitionReading }
  | { kind: "source" }
  | { kind: "source-on-open" };

type ViewChoice = DefinitionViewPreference | "source-on-open";

export function useDefinitionView({
  accountId,
  kind,
  slug,
  text,
  reading,
  inReview,
}: {
  accountId: string;
  kind: DefinitionKind;
  slug: string;
  text: string;
  reading: DefinitionReading | null;
  inReview: boolean;
}) {
  const preference = useDefinitionViewPreference(accountId);
  const [choice, setChoice] = useState<ViewChoice | null>(null);
  const lastReadable = useRef<ReadableDefinitionReading | null>(null);
  const readable = isReadableReading(reading);

  if (choice === null && text && reading) {
    setChoice(preference === "fields" && !readable ? "source-on-open" : preference);
  }

  useLayoutEffect(() => {
    if (readable) lastReadable.current = reading;
  }, [readable, reading]);

  let state: DefinitionViewState;
  if (choice === "fields") {
    if (readable) state = { kind: "fields", reading };
    else if (lastReadable.current) state = { kind: "fields-held", reading: lastReadable.current };
    else state = { kind: "pending" };
  } else {
    state = { kind: choice ?? "pending" };
  }

  const selectView = useCallback(
    (target: DefinitionViewPreference) => {
      if (target === "fields" && !readable) return;
      setDefinitionViewPreference(accountId, target);
      setChoice(target);
    },
    [accountId, readable],
  );

  const showSource = useCallback(() => setChoice("source"), []);

  const enterFieldsIfReadable = useCallback((nextReading: DefinitionReading | null) => {
    if (isReadableReading(nextReading)) {
      lastReadable.current = nextReading;
      setChoice((previous) => (previous === "source-on-open" ? "fields" : previous));
    }
  }, []);

  const effectiveKind = inReview ? "source" : state.kind;
  const shouldFold =
    effectiveKind === "fields" ||
    effectiveKind === "fields-held" ||
    (effectiveKind === "pending" && preference === "fields");

  const fold = useCallback<SourcePrefixFold>(
    (node, mappedPrevious) => {
      const current = definitionReading(kind, slug, node);
      if (!current) return null;
      if (isReadableReading(current)) return safeFoldOffset(node.textContent, current.bodyStart);
      if (isYamlOnlyUnreadable(current)) return safeFoldOffset(node.textContent, mappedPrevious);
      return null;
    },
    [kind, slug],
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
