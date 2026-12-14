import { EditorContent } from "@tiptap/react";
import { ArrowUp } from "lucide-react";
import { type KeyboardEvent, type Ref, useImperativeHandle, useLayoutEffect, useRef } from "react";
import {
  type ComposerDraftSnapshot,
  serializeComposerText,
} from "@/client/chat-submissions/composer-document";
import { IconButton } from "@/components/ui/icon-button";
import { getEditorChrome } from "@/core/editor/chrome";
import { ComposerExpandButton, useComposerEditor } from "@/features/chat/composer";
import { AtReferenceMenu } from "@/features/editor/surfaces/link/AtReferenceMenu";
import { LinkSurfaces } from "@/features/editor/surfaces/link/LinkSurfaces";
import { cn } from "@/lib/utils";
import { useCommentComposerRuntime } from "./CommentSurfaceProvider";

export type CommentComposerHandle = {
  focus: () => void;
  blur: () => void;
  scrollIntoView: (options?: ScrollIntoViewOptions) => void;
};

export type CommentComposerProps = {
  ref?: Ref<CommentComposerHandle>;
  /** Live stored draft from `comment-drafts.ts`; transitioning to `null` clears an unchanged remounted box. */
  draft: ComposerDraftSnapshot | null;
  onDraftChange: (draft: ComposerDraftSnapshot | null) => void;
  /** Caller settles the stored draft on success via `comment-drafts.ts`. */
  onSubmit: (body: string, draft: ComposerDraftSnapshot) => Promise<void>;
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
 * - Typed Markdown and `@` references (no chat-only pickers, skills, or uploads).
 * - Enter sends; Shift+Enter inserts a newline and grows the box.
 * - Escape closes an open `@` menu first, then closes an empty box or blurs a non-empty draft.
 * - Blur closes an empty box and preserves a non-empty draft.
 */
export function CommentComposer({
  ref,
  draft,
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
  const onCloseEmptyRef = useRef(onCloseEmpty);
  onCloseEmptyRef.current = onCloseEmpty;

  const {
    editor,
    editorEmpty,
    hasContent,
    readHasContent,
    snapshot,
    clear,
    expanded,
    setExpanded,
    multiline,
    focusFromFrame,
  } = useComposerEditor({
    initialDraft: draft,
    referenceCatalog,
    onOpenReference,
    onDraftChange: (change) => onDraftChange(change.hasContent ? change.snapshot : null),
    ariaLabel: placeholder,
    editorClassName:
      "prose-tokens composer-input max-h-40 min-w-0 overflow-y-auto py-0.5 outline-none",
    autoFocus: false,
    editable: !disabled,
    onFocus,
    onSubmit: () => void submit(),
    onBlur: () => {
      onBlur?.();
      if (!readHasContent()) onDismissEmpty?.();
    },
  });

  // When the draft store settles (including from an earlier unmounted save), clear if still showing it.
  const prevDraftRef = useRef(draft);
  useLayoutEffect(() => {
    const prev = prevDraftRef.current;
    prevDraftRef.current = draft;
    if (prev !== null && draft === null && readHasContent()) {
      clear({ suppressDraftChange: true });
    }
  }, [draft, readHasContent, clear]);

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
    const submitted = snapshot();
    const body = serializeComposerText(submitted.doc).trim();
    if (!body) return;
    inFlightRef.current = true;
    await onSubmit(body, submitted).finally(() => {
      inFlightRef.current = false;
    });
  }

  // Capture runs before ProseMirror, whose own Escape handling would swallow the key. An open
  // `@` menu is a chrome layer and answers first; a portaled popover (a reference's display-text
  // editor) bubbles here through React but sits outside this box's DOM and closes on its own.
  // A chrome layer can't own this: an open layer keeps the `@` menu from opening.
  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    if ((getEditorChrome(editor)?.layers.length ?? 0) > 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (!readHasContent() && onCloseEmptyRef.current) onCloseEmptyRef.current();
    if (editor && !editor.isDestroyed && editor.isFocused) editor.commands.blur();
  };

  useLayoutEffect(() => {
    if (!expanded) return;
    containerRef.current?.scrollIntoView({ block: "nearest" });
  }, [expanded]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Pointer convenience; keyboard focus reaches the editor directly.
    <div
      ref={containerRef}
      data-comment-composer=""
      onKeyDownCapture={handleKeyDownCapture}
      data-expanded={expanded ? "" : undefined}
      data-multiline={multiline ? "" : undefined}
      onMouseDown={focusFromFrame}
      className={cn("text-tier-compact flex cursor-text items-end gap-1.5", className)}
    >
      <div className="meridian-editor relative min-w-0 flex-1">
        <EditorContent
          editor={editor}
          data-placeholder={editorEmpty ? placeholder : undefined}
          className="relative before:pointer-events-none before:absolute before:inset-x-0 before:top-0.5 before:truncate before:text-base before:leading-relaxed before:text-muted-foreground before:content-[attr(data-placeholder)] md:before:text-[calc(1rem*var(--text-scale))]"
        />
      </div>
      {editor ? <AtReferenceMenu editor={editor} /> : null}
      {editor ? <LinkSurfaces editor={editor} catalog={referenceCatalog} /> : null}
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
