import { EditorContent } from "@tiptap/react";
import { ArrowUp } from "lucide-react";
import { type KeyboardEvent, type Ref, useImperativeHandle, useLayoutEffect, useRef } from "react";
import type {
  ComposerDraftChange,
  ComposerDraftSnapshot,
} from "@/client/chat-submissions/composer-document";
import { IconButton } from "@/components/ui/icon-button";
import { getEditorChrome } from "@/core/editor/chrome";
import {
  ComposerExpandButton,
  useComposerEditor,
  useLiveReferences,
} from "@/features/chat/composer";
import { AtReferenceMenu } from "@/features/editor/surfaces/link/AtReferenceMenu";
import { cn } from "@/lib/utils";
import { useCommentComposerRuntime } from "./CommentSurfaceProvider";

export type CommentComposerHandle = {
  focus: () => void;
  blur: () => void;
  scrollIntoView: (options?: ScrollIntoViewOptions) => void;
};

export type CommentComposerProps = {
  ref?: Ref<CommentComposerHandle>;
  initialDraft?: ComposerDraftSnapshot | null;
  onDraftChange?: (draft: ComposerDraftChange | null) => void;
  /** Resolves `false` when the comment wasn't saved (the caller reports why); the draft stays. */
  onSubmit: (body: string) => Promise<boolean>;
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

  const {
    editor,
    editorEmpty,
    hasContent,
    hasContentRef,
    revision,
    serialize,
    clear,
    expanded,
    setExpanded,
    multiline,
  } = useComposerEditor({
    initialDraft,
    referenceCatalog,
    onOpenReference,
    onDraftChange: (change) => onDraftChange?.(hasContentRef.current ? change : null),
    ariaLabel: placeholder,
    editorClassName: "composer-input max-h-40 min-w-0 overflow-y-auto py-0.5 outline-none",
    autoFocus: autoFocus ? "end" : false,
    editable: !disabled,
    onFocus,
    onSubmit: () => void submit(),
    onBlur: () => {
      onBlur?.();
      if (!hasContentRef.current) onDismissEmpty?.();
    },
  });
  useLiveReferences(editor, null, referenceCatalog);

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
    if (!editor || disabled || inFlightRef.current) return;
    const envelope = serialize();
    const body = envelope?.text.trim();
    if (!envelope || !body) return;
    inFlightRef.current = true;
    const saved = await onSubmit(body).finally(() => {
      inFlightRef.current = false;
    });
    // Text typed while the save was in flight stays. The stored draft belongs to the caller and
    // is settled even when this box unmounted mid-save (a filter or fold); only the editor is gone.
    if (!saved || revision.current !== envelope.acceptedRevision) return;
    onDraftChange?.(null);
    if (!editor.isDestroyed) clear({ suppressDraftChange: true });
  }

  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest("[data-composer-reference]")) {
      return;
    }
    // Let open editor surfaces (such as the `@` reference menu) consume Escape first.
    if ((getEditorChrome(editor)?.layers.length ?? 0) > 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (!hasContentRef.current && onCloseEmpty) {
      onCloseEmpty();
    } else if (editor && !editor.isDestroyed) {
      editor.commands.blur();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Contains the contenteditable TipTap editor and isolates its Escape/keydown handling from ancestor editor/card handlers.
    <div
      ref={containerRef}
      data-comment-composer=""
      data-expanded={expanded ? "" : undefined}
      data-multiline={multiline ? "" : undefined}
      onKeyDownCapture={handleKeyDownCapture}
      onKeyDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        // The frame's padding and gaps put the caret at the end, as a click on blank text would.
        if (!editor || (event.target as Element).closest(".ProseMirror, button")) return;
        event.preventDefault();
        editor.commands.focus("end", { scrollIntoView: false });
      }}
      className={cn("text-tier-compact flex cursor-text items-end gap-1.5", className)}
    >
      <div className="relative min-w-0 flex-1">
        <EditorContent
          editor={editor}
          data-placeholder={editorEmpty ? placeholder : undefined}
          className="relative before:pointer-events-none before:absolute before:inset-x-0 before:top-0.5 before:truncate before:text-base before:leading-relaxed before:text-muted-foreground before:content-[attr(data-placeholder)] md:before:text-[calc(1rem*var(--text-scale))]"
        />
      </div>
      {editor ? <AtReferenceMenu editor={editor} /> : null}
      <div className="flex flex-col items-center justify-between gap-1 self-stretch">
        <ComposerExpandButton
          editor={editor}
          expanded={expanded}
          multiline={multiline}
          onExpandedChange={setExpanded}
          size="xs"
        />
        <IconButton
          size="xs"
          label={submitLabel}
          disabled={disabled || !hasContent}
          className="mt-auto mb-0.5"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void submit()}
        >
          <ArrowUp className="size-3.5" aria-hidden />
        </IconButton>
      </div>
    </div>
  );
}
