import type { Editor } from "@tiptap/core";
import {
  type CompositionEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { endUndoStep, redoEditorHistory, undoEditorHistory } from "@/core/editor/editor-history";
import { cn } from "@/lib/utils";
import { UnaddressableRowNotice } from "./DefinitionRow";
import { type DefinitionKind, definitionReading, isReadableReading } from "./definition-reading";
import type { FieldChange } from "./field-write";
import { applyTextSplice, textSplice } from "./text-splice";

type WriteField = (changes: readonly FieldChange[], options?: { discrete?: boolean }) => boolean;

const isApplePlatform = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

function readStringField(
  editor: Editor,
  kind: DefinitionKind,
  slug: string,
  fieldKey: "name" | "description",
  fallback: string,
): string {
  const node = editor.state.doc.firstChild;
  if (node?.type.name !== "code_block") return fallback;
  const reading = definitionReading(kind, slug, node);
  if (!isReadableReading(reading)) return fallback;
  const value = reading.fields[fieldKey];
  return typeof value === "string" ? value : "";
}

function mapCaretPosition(prev: string, next: string, pos: number): number {
  const { from, to, insert } = textSplice(prev, next);
  if (pos <= from) return pos;
  if (pos >= to) return pos + (insert.length - (to - from));
  return from + insert.length;
}

function useSyncedTextField<El extends HTMLInputElement | HTMLTextAreaElement>({
  editor,
  kind,
  slug,
  fieldKey,
  value,
  write,
  onUnaddressable,
}: {
  editor: Editor;
  kind: DefinitionKind;
  slug: string;
  fieldKey: "name" | "description";
  value: string;
  write: WriteField;
  onUnaddressable?: (unaddressable: boolean) => void;
}) {
  const ref = useRef<El | null>(null);
  const lastShownRef = useRef(value);
  const composingRef = useRef(false);
  const compositionStartRef = useRef(value);

  const syncHeight = useCallback(() => {
    const el = ref.current;
    if (!(el instanceof HTMLTextAreaElement)) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || composingRef.current) return;
    if (el.value !== value) {
      const focused = document.activeElement === el;
      const start = focused ? (el.selectionStart ?? el.value.length) : null;
      const end = focused ? (el.selectionEnd ?? el.value.length) : null;
      const prev = el.value;
      el.value = value;
      if (focused && start !== null && end !== null) {
        const nextStart = mapCaretPosition(prev, value, start);
        const nextEnd = mapCaretPosition(prev, value, end);
        el.setSelectionRange(nextStart, nextEnd);
      }
    }
    lastShownRef.current = value;
    syncHeight();
  }, [syncHeight, value]);

  // Re-measure textarea on container width changes.
  useEffect(() => {
    const el = ref.current;
    if (!(el instanceof HTMLTextAreaElement) || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => syncHeight());
    observer.observe(el);
    return () => observer.disconnect();
  }, [syncHeight]);

  const commit = useCallback(
    (base: string) => {
      const el = ref.current;
      if (!el) return;
      const inputValue = el.value;
      const latestReading = readStringField(editor, kind, slug, fieldKey, base);
      const next = applyTextSplice(base, inputValue, latestReading);
      const ok = write([{ path: [fieldKey], value: next }], { discrete: false });
      if (!ok) {
        el.value = lastShownRef.current;
        syncHeight();
        onUnaddressable?.(true);
        return;
      }
      onUnaddressable?.(false);
      lastShownRef.current = next;
      if (el.value !== next) {
        const start = el.selectionStart ?? next.length;
        const end = el.selectionEnd ?? next.length;
        el.value = next;
        el.setSelectionRange(
          mapCaretPosition(inputValue, next, start),
          mapCaretPosition(inputValue, next, end),
        );
      }
      syncHeight();
    },
    [editor, fieldKey, kind, onUnaddressable, slug, syncHeight, write],
  );

  const onChange = useCallback(() => {
    syncHeight();
    if (composingRef.current) return;
    commit(lastShownRef.current);
  }, [commit, syncHeight]);

  const onCompositionStart = useCallback((_event: CompositionEvent<El>) => {
    composingRef.current = true;
    compositionStartRef.current = lastShownRef.current;
  }, []);

  const onCompositionEnd = useCallback(
    (_event: CompositionEvent<El>) => {
      composingRef.current = false;
      commit(compositionStartRef.current);
    },
    [commit],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<El>) => {
      if (composingRef.current || event.nativeEvent.isComposing) return;
      const key = event.key.toLowerCase();
      const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) redoEditorHistory(editor);
        else undoEditorHistory(editor);
        return;
      }
      if (!isApplePlatform() && event.ctrlKey && !event.metaKey && !event.altKey && key === "y") {
        event.preventDefault();
        redoEditorHistory(editor);
      }
    },
    [editor],
  );

  const onFocus = useCallback(() => {
    if (!editor.isDestroyed) endUndoStep(editor.state);
  }, [editor]);

  const onBlur = useCallback(() => {
    if (!editor.isDestroyed) endUndoStep(editor.state);
  }, [editor]);

  return {
    ref,
    onChange,
    onCompositionStart,
    onCompositionEnd,
    onKeyDown,
    onFocus,
    onBlur,
  };
}

const INPUT_BASE =
  "block w-[calc(100%+1rem)] -ml-2 rounded-md border border-transparent bg-transparent px-2 py-1 text-foreground placeholder:text-muted-foreground/70 hover:border-border-subtle focus:border-border focus:bg-card focus:outline-2 focus:outline-focus focus:-outline-offset-1 read-only:hover:border-transparent disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-transparent";

export function DefinitionNameInput({
  editor,
  kind,
  slug,
  value,
  placeholder,
  ariaLabel,
  editable,
  held,
  write,
  onRevealKey,
}: {
  editor: Editor;
  kind: DefinitionKind;
  slug: string;
  value: string;
  placeholder: string;
  ariaLabel: string;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  const [unaddressable, setUnaddressable] = useState(false);
  const handlers = useSyncedTextField<HTMLInputElement>({
    editor,
    kind,
    slug,
    fieldKey: "name",
    value,
    write,
    onUnaddressable: setUnaddressable,
  });

  return (
    <div data-definition-field="name">
      <input
        {...handlers}
        type="text"
        defaultValue={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        spellCheck={false}
        readOnly={held}
        disabled={!editable}
        className={cn(INPUT_BASE, "text-lg leading-6 font-semibold tracking-[-0.01em]")}
      />
      {unaddressable ? <UnaddressableRowNotice onReveal={() => onRevealKey("name")} /> : null}
    </div>
  );
}

export function DefinitionDescriptionInput({
  editor,
  kind,
  slug,
  value,
  placeholder,
  ariaLabel,
  editable,
  held,
  write,
  onRevealKey,
}: {
  editor: Editor;
  kind: DefinitionKind;
  slug: string;
  value: string;
  placeholder: string;
  ariaLabel: string;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  const [unaddressable, setUnaddressable] = useState(false);
  const handlers = useSyncedTextField<HTMLTextAreaElement>({
    editor,
    kind,
    slug,
    fieldKey: "description",
    value,
    write,
    onUnaddressable: setUnaddressable,
  });

  return (
    <div data-definition-field="description">
      <textarea
        {...handlers}
        rows={1}
        defaultValue={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        readOnly={held}
        disabled={!editable}
        className={cn(INPUT_BASE, "resize-none overflow-hidden text-[0.8125rem] leading-[1.35rem]")}
      />
      {unaddressable ? (
        <UnaddressableRowNotice onReveal={() => onRevealKey("description")} />
      ) : null}
    </div>
  );
}
