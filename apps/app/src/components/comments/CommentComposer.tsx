import { ArrowUp } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

export type CommentComposerProps = {
  ref?: Ref<HTMLTextAreaElement>;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => Promise<void> | void;
  /** Escape on an empty box: close and return focus where appropriate. */
  onCloseEmpty?: () => void;
  /** Blur on an empty box: close without taking focus back. */
  onDismissEmpty?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  placeholder: string;
  submitLabel: string;
  disabled?: boolean;
  autoFocus?: boolean;
  leading?: ReactNode;
  className?: string;
};

/**
 * Shared one-line comment/reply composer:
 * - Enter sends; Shift+Enter inserts a newline and grows the box immediately.
 * - Escape leaves the box: closes when empty, keeps the draft when non-empty.
 * - Blur closes when empty, keeps the draft when non-empty.
 */
export function CommentComposer({
  ref,
  value,
  onChange,
  onSubmit,
  onCloseEmpty,
  onDismissEmpty,
  onFocus,
  onBlur,
  placeholder,
  submitLabel,
  disabled = false,
  autoFocus = false,
  leading,
  className,
}: CommentComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  useImperativeHandle(ref, () => textareaRef.current as HTMLTextAreaElement);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    fitHeight(el);
  }, [value]);

  // A box measured while its pane was hidden (Write ↔ Chat) reads 0 height; refit when its width settles.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitHeight(el);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (autoFocus) textareaRef.current?.focus();
  }, [autoFocus]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (value.trim() && !disabled) void onSubmit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!value.trim()) {
        if (onCloseEmpty) {
          onCloseEmpty();
        } else {
          textareaRef.current?.blur();
        }
      } else {
        textareaRef.current?.blur();
      }
    }
  };

  return (
    <div className={cn("flex items-start gap-1.5", className)}>
      {leading}
      <textarea
        ref={textareaRef}
        rows={1}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={onFocus}
        onBlur={() => {
          onBlur?.();
          if (!value.trim()) onDismissEmpty?.();
        }}
        placeholder={placeholder}
        disabled={disabled}
        className="max-h-40 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-1 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
      />
      <IconButton
        size="xs"
        label={submitLabel}
        disabled={disabled || !value.trim()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (value.trim() && !disabled) void onSubmit();
        }}
      >
        <ArrowUp className="size-3.5" aria-hidden />
      </IconButton>
    </div>
  );
}

function fitHeight(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}
