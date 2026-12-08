import { EditorContent } from "@tiptap/react";
import { ArrowUp } from "lucide-react";
import {
  type KeyboardEvent,
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import type {
  ComposerDraftChange,
  ComposerDraftSnapshot,
} from "@/client/chat-submissions/composer-document";
import { IconButton } from "@/components/ui/icon-button";
import { getEditorChrome } from "@/core/editor/chrome";
import { useComposerEditor } from "@/features/chat/composer";
import { AtReferenceMenu } from "@/features/editor/surfaces/link/AtReferenceMenu";
import { cn } from "@/lib/utils";
import { useCommentComposerRuntime } from "./CommentLinkProvider";

export type CommentComposerHandle = {
  focus: () => void;
  blur: () => void;
  scrollIntoView: (options?: ScrollIntoViewOptions) => void;
};

export type CommentComposerProps = {
  ref?: Ref<CommentComposerHandle>;
  initialDraft?: ComposerDraftSnapshot | null;
  onDraftChange?: (draft: ComposerDraftChange | null) => void;
  /** Return `false` (or reject) to keep the draft on failure; otherwise clears the box. */
  onSubmit: (body: string) => Promise<boolean | void> | boolean | void;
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
  className?: string;
};

/**
 * Shared one-line comment/reply composer built on the chat composer's editor core:
 * - Typed Markdown and `@` references (no chat-only pickers, skills, uploads, or expand).
 * - Enter sends; Shift+Enter inserts a newline and grows the box.
 * - Escape closes an open `@` menu first, then closes an empty box or blurs a non-empty draft.
 * - Blur closes an empty box and preserves a non-empty draft.
 */
export function CommentComposer({
  ref,
  initialDraft = null,
  onDraftChange,
  onSubmit,
  onCloseEmpty,
  onDismissEmpty,
  onFocus,
  onBlur,
  placeholder,
  submitLabel,
  disabled = false,
  autoFocus = false,
  className,
}: CommentComposerProps) {
  const { referenceCatalog, onOpenReference } = useCommentComposerRuntime();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const onCloseEmptyRef = useRef(onCloseEmpty);
  onCloseEmptyRef.current = onCloseEmpty;
  const onDismissEmptyRef = useRef(onDismissEmpty);
  onDismissEmptyRef.current = onDismissEmpty;
  const onBlurRef = useRef(onBlur);
  onBlurRef.current = onBlur;

  const { editor, editorEmpty, hasContent, hasContentRef, revision, serialize, clear } =
    useComposerEditor({
      initialDraft,
      referenceCatalog,
      onOpenReference,
      onDraftChange: (change) => {
        onDraftChangeRef.current?.(hasContentRef.current ? change : null);
      },
      ariaLabel: placeholder,
      editorClassName: "composer-input max-h-40 min-w-0 overflow-y-auto py-0.5 outline-none",
      autoFocus: autoFocus ? "end" : false,
      editable: !disabled,
      onFocus,
      onBlur: () => {
        onBlurRef.current?.();
        if (!hasContentRef.current) onDismissEmptyRef.current?.();
      },
    });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (autoFocus && editor && !editor.isDestroyed) {
      editor.commands.focus("end", { scrollIntoView: false });
    }
  }, [autoFocus, editor]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        if (editor && !editor.isDestroyed) {
          editor.commands.focus("end", { scrollIntoView: false });
        }
      },
      blur: () => {
        if (editor && !editor.isDestroyed) {
          editor.commands.blur();
        }
      },
      scrollIntoView: (options) => {
        containerRef.current?.scrollIntoView(options);
      },
    }),
    [editor],
  );

  async function submit() {
    if (
      !editor ||
      editor.isDestroyed ||
      disabledRef.current ||
      inFlightRef.current ||
      !hasContentRef.current
    ) {
      return;
    }
    const envelope = serialize();
    const trimmed = envelope?.text.trim() ?? "";
    if (!trimmed || !envelope) return;
    inFlightRef.current = true;
    let ok = false;
    try {
      const result = await onSubmitRef.current(trimmed);
      ok = result !== false;
    } catch {
      ok = false;
    } finally {
      inFlightRef.current = false;
    }
    if (!mountedRef.current || editor.isDestroyed || !ok) return;
    if (revision.current === envelope.acceptedRevision) {
      clear({ suppressDraftChange: true });
      onDraftChangeRef.current?.(null);
    }
  }

  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    const chrome = getEditorChrome(editor);
    if (!chrome) return;
    const send = () => {
      if (editor?.view.composing) return false;
      void submitRef.current();
      return true;
    };
    return chrome.registerKeymap({
      id: "comment-composer-submit",
      scope: "document",
      bindings: {
        Enter: send,
        "Mod-Enter": send,
      },
    });
  }, [editor]);

  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest("[data-composer-reference]")) {
      return;
    }
    // Let open editor surfaces (such as the `@` reference menu) consume Escape first.
    if ((getEditorChrome(editor)?.layers.length ?? 0) > 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (!hasContentRef.current && onCloseEmptyRef.current) {
      onCloseEmptyRef.current();
    } else if (editor && !editor.isDestroyed) {
      editor.commands.blur();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Contains the contenteditable TipTap editor and isolates its Escape/keydown handling from ancestor editor/card handlers.
    <div
      ref={containerRef}
      data-comment-composer=""
      onKeyDownCapture={handleKeyDownCapture}
      onKeyDown={(event) => event.stopPropagation()}
      className={cn("flex items-end gap-1.5", className)}
    >
      <EditorContent
        editor={editor}
        data-placeholder={editorEmpty ? placeholder : undefined}
        className="relative min-w-0 flex-1 before:pointer-events-none before:absolute before:inset-x-0 before:top-0.5 before:truncate before:text-base before:leading-relaxed before:text-muted-foreground before:content-[attr(data-placeholder)] md:before:text-[calc(1rem*var(--text-scale))]"
      />
      {editor ? <AtReferenceMenu editor={editor} /> : null}
      <IconButton
        size="xs"
        label={submitLabel}
        disabled={disabled || !hasContent}
        className="mb-0.5"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => void submit()}
      >
        <ArrowUp className="size-3.5" aria-hidden />
      </IconButton>
    </div>
  );
}
