import { t } from "@lingui/core/macro";
import { TextSelection } from "@tiptap/pm/state";
import { type NodeViewProps, NodeViewWrapper, useEditorState } from "@tiptap/react";
import { X } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { redoEditorHistory, undoEditorHistory } from "@/core/editor/editor-history";
import { cn } from "@/lib/utils";
import { uncommentedInline } from "./comment-conversion";
import { getInlineCommentUi } from "./inline-comment-ui";

function commentDelimiters(syntax: unknown): { open: string; close: string; cue: string } {
  if (syntax === "obsidian") {
    return { open: "%%", close: "%%", cue: "%%" };
  }
  return { open: "<!--", close: "-->", cue: "<!--" };
}

function getCaretOffset(el: HTMLElement): { start: number; end: number; total: number } {
  const total = (el.textContent ?? "").length;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return { start: 0, end: 0, total };
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) {
    return { start: 0, end: 0, total };
  }
  const preStart = range.cloneRange();
  preStart.selectNodeContents(el);
  preStart.setEnd(range.startContainer, range.startOffset);
  const preEnd = range.cloneRange();
  preEnd.selectNodeContents(el);
  preEnd.setEnd(range.endContainer, range.endOffset);
  return { start: preStart.toString().length, end: preEnd.toString().length, total };
}

function placeCaretAtEnd(el: HTMLElement): void {
  el.focus();
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

export function InlineCommentNodeView({ node, editor, getPos, selected }: NodeViewProps) {
  const controller = getInlineCommentUi(editor);
  const ui = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const isEditable = useEditorState({
    editor,
    selector: ({ editor: target }) => target.isEditable,
  });

  const text = typeof node.attrs.text === "string" ? node.attrs.text : "";
  const syntax = node.attrs.syntax === "obsidian" ? "obsidian" : "html";
  const { open: openDelim, close: closeDelim, cue } = commentDelimiters(syntax);

  const [localExpanded, setLocalExpanded] = useState(false);
  const editableRef = useRef<HTMLSpanElement | null>(null);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const downPointRef = useRef<{ x: number; y: number } | null>(null);

  const pos = typeof getPos === "function" ? getPos() : undefined;

  useEffect(() => {
    if (typeof pos !== "number") return;
    if (ui.autoFocusPos !== pos) return;
    controller.clearAutoFocus(pos);
    setLocalExpanded(true);
    requestAnimationFrame(() => {
      if (editableRef.current) placeCaretAtEnd(editableRef.current);
    });
  }, [controller, pos, ui.autoFocusNonce, ui.autoFocusPos]);

  const expanded = ui.display === "expanded" || localExpanded;

  // Keep contentEditable DOM text in sync with external/Undo updates without jumping caret while typing.
  useLayoutEffect(() => {
    const el = editableRef.current;
    if (!expanded || !el) return;
    if (el.textContent !== text) {
      el.textContent = text;
      if (document.activeElement === el) placeCaretAtEnd(el);
    }
  }, [expanded, text]);

  const focusProseBeside = useCallback(
    (side: "before" | "after") => {
      if (editor.isDestroyed) return;
      const currentPos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof currentPos !== "number") return;
      const targetPos = side === "before" ? currentPos : currentPos + node.nodeSize;
      const clamped = Math.max(0, Math.min(editor.state.doc.content.size, targetPos));
      const tr = editor.state.tr.setSelection(
        TextSelection.near(editor.state.doc.resolve(clamped)),
      );
      editor.view.dispatch(tr);
      editor.view.focus();
    },
    [editor, getPos, node.nodeSize],
  );

  const unwrapComment = useCallback(
    (rawText: string) => {
      if (!editor.isEditable || editor.isDestroyed) return;
      const currentPos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof currentPos !== "number") return;
      const tr = editor.state.tr.replaceWith(
        currentPos,
        currentPos + node.nodeSize,
        uncommentedInline(editor.state.schema, rawText),
      );
      tr.setSelection(
        TextSelection.near(tr.doc.resolve(Math.min(currentPos, tr.doc.content.size))),
      );
      editor.view.dispatch(tr);
      editor.view.focus();
    },
    [editor, getPos, node.nodeSize],
  );

  const removeComment = useCallback(() => {
    unwrapComment("");
  }, [unwrapComment]);

  const handlePipMouseDown = useCallback((event: MouseEvent<HTMLSpanElement>) => {
    downPointRef.current = { x: event.clientX, y: event.clientY };
  }, []);

  const handlePipClick = useCallback(
    (event: MouseEvent<HTMLSpanElement>) => {
      // If the user dragged to highlight prose across the pill, don't hijack their selection.
      const start = downPointRef.current;
      downPointRef.current = null;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) {
        return;
      }
      if (!editor.state.selection.empty) return;
      event.preventDefault();
      setLocalExpanded(true);
      requestAnimationFrame(() => {
        if (editableRef.current) placeCaretAtEnd(editableRef.current);
      });
    },
    [editor],
  );

  const handleInput = useCallback(
    (event: FormEvent<HTMLSpanElement>) => {
      if (!editor.isEditable || editor.isDestroyed) return;
      const currentPos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof currentPos !== "number") return;
      const currentNode = editor.state.doc.nodeAt(currentPos);
      if (currentNode?.type.name !== "inline_comment") return;
      const nextText = (event.currentTarget.textContent ?? "").replace(/\r?\n/g, " ");
      const tr = editor.state.tr.setNodeMarkup(currentPos, undefined, {
        ...currentNode.attrs,
        text: nextText,
      });
      editor.view.dispatch(tr);
    },
    [editor, getPos],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLSpanElement>) => {
      // One undo history: the span's native one would rewind text the editor already recorded.
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && (key === "z" || key === "y")) {
        event.preventDefault();
        event.stopPropagation();
        if (key === "y" || event.shiftKey) redoEditorHistory(editor);
        else undoEditorHistory(editor);
        return;
      }
      if (event.key === "Escape" || event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        setLocalExpanded(false);
        focusProseBeside("after");
        return;
      }
      const { start, end, total } = getCaretOffset(event.currentTarget);
      if (event.key === "Backspace" && start === 0 && end === 0 && isEditable) {
        event.preventDefault();
        event.stopPropagation();
        unwrapComment(event.currentTarget.textContent ?? "");
        return;
      }
      if (event.key === "ArrowLeft" && start === 0 && end === 0) {
        event.preventDefault();
        event.stopPropagation();
        setLocalExpanded(false);
        focusProseBeside("before");
        return;
      }
      if (event.key === "ArrowRight" && start === total && end === total) {
        event.preventDefault();
        event.stopPropagation();
        setLocalExpanded(false);
        focusProseBeside("after");
      }
    },
    [editor, focusProseBeside, isEditable, unwrapComment],
  );

  const handleBlur = useCallback(() => {
    if (ui.display === "expanded") return;
    requestAnimationFrame(() => {
      if (wrapRef.current?.contains(document.activeElement)) return;
      setLocalExpanded(false);
    });
  }, [ui.display]);

  const trimmed = text.trim();
  const preview = trimmed.length > 26 ? `${trimmed.slice(0, 26)}…` : trimmed;
  const placeholder = t`Comment`;

  return (
    <NodeViewWrapper
      as="span"
      ref={wrapRef}
      contentEditable={false}
      data-inline-comment=""
      data-comment-syntax={syntax}
      data-expanded={expanded ? "true" : "false"}
      className={cn("meridian-inline-comment", selected && "is-selected")}
    >
      {expanded ? (
        <span className="meridian-inline-comment-open">
          <span className="meridian-inline-comment-delim" aria-hidden>
            {openDelim}{" "}
          </span>
          {/* biome-ignore lint/a11y/useSemanticElements: inline wrapping contentEditable requires span so comment flows across prose lines */}
          <span
            ref={editableRef}
            data-inline-comment-editable=""
            role="textbox"
            aria-label={t`Inline comment`}
            tabIndex={0}
            contentEditable={isEditable ? "plaintext-only" : false}
            suppressContentEditableWarning
            data-placeholder={placeholder}
            onInput={handleInput}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
            className="meridian-inline-comment-editable"
          />
          <span className="meridian-inline-comment-delim" aria-hidden>
            {" "}
            {closeDelim}
          </span>
          {isEditable ? (
            <button
              type="button"
              data-inline-comment-remove=""
              onMouseDown={(event) => event.preventDefault()}
              onClick={removeComment}
              className="meridian-inline-comment-remove"
              aria-label={t`Delete comment`}
              title={t`Delete comment`}
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          ) : null}
        </span>
      ) : (
        /* biome-ignore lint/a11y/useSemanticElements: span allows ProseMirror drag-selection to cross collapsed inline comments without button event capture */
        <span
          role="button"
          tabIndex={0}
          onMouseDown={handlePipMouseDown}
          onClick={handlePipClick}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setLocalExpanded(true);
              requestAnimationFrame(() => {
                if (editableRef.current) placeCaretAtEnd(editableRef.current);
              });
            }
          }}
          className="meridian-inline-comment-pip"
          aria-label={trimmed ? t`Edit comment: ${trimmed}` : t`Edit empty comment`}
          title={trimmed || t`Empty comment`}
        >
          <span className="meridian-inline-comment-delim" aria-hidden>
            {cue}
          </span>
          {preview ? <span className="meridian-inline-comment-preview">{preview}</span> : null}
        </span>
      )}
    </NodeViewWrapper>
  );
}
