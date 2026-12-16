import {
  type FocusEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isEditorUndoKey } from "@/core/properties/use-synced-text-field";
import { cn } from "@/lib/utils";

export type CloseField = (options?: { restoreFocus?: boolean }) => void;

export const PROPERTY_INLINE_INPUT_CLASS =
  "focus-ring block w-full rounded-md border border-border-subtle bg-ink-fill px-2 py-1 text-xs leading-4 text-foreground placeholder:text-muted-foreground transition-colors focus:border-focus read-only:opacity-80 disabled:cursor-not-allowed disabled:opacity-60";

export function isStayingInFieldRow(
  currentTarget: HTMLElement,
  relatedTarget: EventTarget | null,
): boolean {
  if (!(relatedTarget instanceof Node)) return false;
  const row = currentTarget.closest("[data-definition-field], [data-property-row]");
  return Boolean(row?.contains(relatedTarget));
}

export function InlineTextField({
  value,
  multiline = false,
  placeholder,
  ariaLabel,
  editable,
  held,
  spellCheck,
  className,
  onCommit,
  onClose,
  onUnaddressable,
}: {
  value: string;
  multiline?: boolean;
  placeholder?: string;
  ariaLabel: string;
  editable: boolean;
  held: boolean;
  spellCheck?: boolean;
  className?: string;
  onCommit: (next: string) => boolean;
  onClose: CloseField;
  onUnaddressable?: (unaddressable: boolean) => void;
}) {
  const [draft, setDraft] = useState(value);
  const doneRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const syncHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, []);

  useEffect(() => {
    const el = multiline ? textareaRef.current : inputRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const end = el.value.length;
    el.setSelectionRange(end, end);
  }, [multiline]);

  useLayoutEffect(() => {
    if (multiline) syncHeight();
  }, [draft, multiline, syncHeight]);

  useEffect(() => {
    if (!multiline) return;
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => syncHeight());
    observer.observe(el);
    return () => observer.disconnect();
  }, [multiline, syncHeight]);

  const commitDraft = (): boolean => {
    if (held || !editable) return true;
    if (draft === value) return true;
    const ok = onCommit(draft);
    onUnaddressable?.(!ok);
    return ok;
  };

  const commitAndClose = (restoreFocus: boolean) => {
    if (doneRef.current) return;
    if (!commitDraft()) return;
    doneRef.current = true;
    onClose({ restoreFocus });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      doneRef.current = true;
      setDraft(value);
      onClose({ restoreFocus: true });
      return;
    }
    if (event.key === "Enter" && (!multiline || !event.shiftKey)) {
      event.preventDefault();
      commitAndClose(true);
      return;
    }
    if (draft !== value && isEditorUndoKey(event)) {
      event.stopPropagation();
    }
  };

  const handleBlur = (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (doneRef.current) return;
    const staying = isStayingInFieldRow(event.currentTarget, event.relatedTarget);
    if (!commitDraft()) return;
    if (!staying) {
      doneRef.current = true;
      onClose({ restoreFocus: false });
    }
  };

  if (multiline) {
    return (
      <textarea
        ref={textareaRef}
        rows={1}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        placeholder={placeholder}
        aria-label={ariaLabel}
        spellCheck={spellCheck}
        readOnly={held}
        disabled={!editable}
        className={cn(PROPERTY_INLINE_INPUT_CLASS, "resize-none overflow-hidden", className)}
      />
    );
  }

  return (
    <input
      ref={inputRef}
      type="text"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      placeholder={placeholder}
      aria-label={ariaLabel}
      spellCheck={spellCheck}
      readOnly={held}
      disabled={!editable}
      className={cn(PROPERTY_INLINE_INPUT_CLASS, "max-md:min-h-10 coarse:min-h-10", className)}
    />
  );
}

export function InlineNumberField({
  value,
  ariaLabel,
  editable,
  held,
  allowClear = false,
  className,
  onCommit,
  onClear,
  onClose,
}: {
  value: number;
  ariaLabel: string;
  editable: boolean;
  held: boolean;
  allowClear?: boolean;
  className?: string;
  onCommit: (next: number) => boolean;
  onClear?: () => boolean;
  onClose: CloseField;
}) {
  const formatted = String(value);
  const [draft, setDraft] = useState(formatted);
  const [invalid, setInvalid] = useState(false);
  const doneRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
  }, []);

  const commitDraft = (): boolean => {
    if (held || !editable) return true;
    const trimmed = draft.trim();
    if (trimmed === "") {
      if (allowClear && onClear) {
        setInvalid(false);
        return onClear();
      }
      setDraft(formatted);
      setInvalid(false);
      return true;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      if (allowClear) {
        setInvalid(true);
        return false;
      }
      setDraft(formatted);
      return true;
    }
    setInvalid(false);
    if (Object.is(parsed, value)) return true;
    return onCommit(parsed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      doneRef.current = true;
      setDraft(formatted);
      setInvalid(false);
      onClose({ restoreFocus: true });
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (doneRef.current) return;
      if (!commitDraft()) return;
      doneRef.current = true;
      onClose({ restoreFocus: true });
      return;
    }
    if (draft !== formatted && isEditorUndoKey(event)) {
      event.stopPropagation();
    }
  };

  const handleBlur = (event: FocusEvent<HTMLInputElement>) => {
    if (doneRef.current) return;
    const staying = isStayingInFieldRow(event.currentTarget, event.relatedTarget);
    if (!commitDraft()) return;
    if (!staying) {
      doneRef.current = true;
      onClose({ restoreFocus: false });
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode="decimal"
      value={draft}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      readOnly={held}
      disabled={!editable}
      onChange={(event) => {
        setDraft(event.target.value);
        if (invalid) setInvalid(false);
      }}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      className={cn(
        PROPERTY_INLINE_INPUT_CLASS,
        "max-w-44 tabular-nums aria-invalid:border-warning-ink max-md:min-h-10 coarse:min-h-10",
        className,
      )}
    />
  );
}
