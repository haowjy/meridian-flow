import type { Editor } from "@tiptap/core";
import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { endUndoStep, redoEditorHistory, undoEditorHistory } from "@/core/editor/editor-history";
import { applyTextSplice, textSplice } from "./text-splice";

const isApplePlatform = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

export function isEditorUndoKey(event: KeyboardEvent<HTMLElement>): boolean {
  const key = event.key.toLowerCase();
  const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
  if (mod && key === "z") return true;
  return !isApplePlatform() && event.ctrlKey && !event.metaKey && !event.altKey && key === "y";
}

export function handleEditorUndoKeyDown(
  editor: Editor,
  event: KeyboardEvent<HTMLElement>,
  composing: boolean,
) {
  if (composing || event.nativeEvent.isComposing) return;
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
}

function mapCaretPosition(prev: string, next: string, pos: number): number {
  const { from, to, insert } = textSplice(prev, next);
  if (pos <= from) return pos;
  if (pos >= to) return pos + (insert.length - (to - from));
  return from + insert.length;
}

function showValue(el: HTMLInputElement | HTMLTextAreaElement, next: string) {
  const prev = el.value;
  if (prev === next) return;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  el.value = next;
  if (document.activeElement === el && start !== null && end !== null) {
    el.setSelectionRange(mapCaretPosition(prev, next, start), mapCaretPosition(prev, next, end));
  }
}

export function useSyncedTextField<
  El extends HTMLInputElement | HTMLTextAreaElement,
  TReading,
  TChanges,
>({
  editor,
  read,
  changes,
  value,
  write,
  onUnaddressable,
}: {
  editor: Editor;
  read: (reading: TReading) => string;
  changes: (latest: TReading, next: string) => TChanges;
  value: string;
  write: (build: (latest: TReading) => TChanges, options?: { discrete?: boolean }) => boolean;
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
    showValue(el, value);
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
      if (el.readOnly || el.disabled) {
        lastShownRef.current = value;
        showValue(el, value);
        syncHeight();
        return;
      }
      const input = el.value;
      let next = lastShownRef.current;
      const ok = write(
        (latest) => {
          next = applyTextSplice(base, input, read(latest));
          return changes(latest, next);
        },
        { discrete: false },
      );
      if (ok) lastShownRef.current = next;
      showValue(el, lastShownRef.current);
      onUnaddressable?.(!ok);
      syncHeight();
    },
    [changes, onUnaddressable, read, syncHeight, value, write],
  );

  const onChange = useCallback(() => {
    if (composingRef.current) syncHeight();
    else commit(lastShownRef.current);
  }, [commit, syncHeight]);

  const onCompositionStart = useCallback(() => {
    composingRef.current = true;
    compositionStartRef.current = lastShownRef.current;
  }, []);

  const onCompositionEnd = useCallback(() => {
    composingRef.current = false;
    commit(compositionStartRef.current);
  }, [commit]);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<El>) => {
      handleEditorUndoKeyDown(editor, event, composingRef.current);
    },
    [editor],
  );

  const closeUndoStep = useCallback(() => {
    if (!editor.isDestroyed) endUndoStep(editor.state);
  }, [editor]);

  return {
    ref,
    onChange,
    onCompositionStart,
    onCompositionEnd,
    onKeyDown,
    onFocus: closeUndoStep,
    onBlur: closeUndoStep,
  };
}
