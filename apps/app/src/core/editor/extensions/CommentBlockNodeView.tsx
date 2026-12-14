import { t } from "@lingui/core/macro";
import { TextSelection } from "@tiptap/pm/state";
import {
  NodeViewContent,
  type NodeViewProps,
  NodeViewWrapper,
  useEditorState,
} from "@tiptap/react";
import { ChevronUp, Trash2 } from "lucide-react";
import { useCallback } from "react";
import { cn } from "@/lib/utils";
import { getInlineCommentState, inlineCommentDisplayKey } from "./comment-conversion";

export function CommentBlockNodeView({ node, editor, getPos, selected }: NodeViewProps) {
  const editorState = useEditorState({
    editor,
    selector: ({ editor: target }) => {
      const currentPos = typeof getPos === "function" ? getPos() : undefined;
      const { display, expanded } = getInlineCommentState(target.state);
      let selectionInside = false;
      if (typeof currentPos === "number") {
        const { from, to } = target.state.selection;
        selectionInside = from >= currentPos + 1 && to <= currentPos + node.nodeSize - 1;
      }
      return {
        isEditable: target.isEditable,
        display,
        expanded:
          display === "expanded" ||
          selectionInside ||
          (typeof currentPos === "number" && expanded.has(currentPos)),
      };
    },
  });

  const { expanded, display } = editorState;
  const syntax = node.attrs.syntax === "obsidian" ? "obsidian" : "html";
  const openDelim = syntax === "obsidian" ? "%%" : "<!--";
  const closeDelim = syntax === "obsidian" ? "%%" : "-->";

  const fullText = node.textContent;
  const firstLine =
    fullText
      .split("\n")
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "";
  const lineCount = fullText.length > 0 ? fullText.split("\n").length : 0;

  const handleExpand = useCallback(() => {
    if (editor.isDestroyed) return;
    const currentPos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof currentPos !== "number") return;
    const targetPos = Math.min(currentPos + 1, editor.state.doc.content.size);
    const tr = editor.state.tr
      .setSelection(TextSelection.near(editor.state.doc.resolve(targetPos)))
      .setMeta(inlineCommentDisplayKey, { expand: currentPos });
    editor.view.dispatch(tr);
    editor.view.focus();
  }, [editor, getPos]);

  const handleCollapse = useCallback(() => {
    if (editor.isDestroyed) return;
    const currentPos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof currentPos !== "number") return;
    const afterPos = Math.min(currentPos + node.nodeSize, editor.state.doc.content.size);
    const tr = editor.state.tr
      .setSelection(TextSelection.near(editor.state.doc.resolve(afterPos)))
      .setMeta(inlineCommentDisplayKey, { collapse: currentPos });
    editor.view.dispatch(tr);
  }, [editor, getPos, node.nodeSize]);

  const handleDelete = useCallback(() => {
    if (!editor.isEditable || editor.isDestroyed) return;
    const currentPos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof currentPos !== "number") return;
    const tr = editor.state.tr
      .delete(currentPos, currentPos + node.nodeSize)
      .setMeta(inlineCommentDisplayKey, { collapse: currentPos });
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(currentPos, tr.doc.content.size))));
    editor.view.dispatch(tr);
    editor.view.focus();
  }, [editor, getPos, node.nodeSize]);

  return (
    <NodeViewWrapper
      data-comment-block=""
      data-comment-syntax={syntax}
      data-expanded={expanded ? "true" : "false"}
      className={cn("meridian-comment-block", selected && "is-selected")}
    >
      {!expanded ? (
        <button
          type="button"
          contentEditable={false}
          onClick={handleExpand}
          className="meridian-comment-block-collapsed"
          aria-label={firstLine ? t`Expand comment: ${firstLine}` : t`Expand empty comment`}
        >
          <span className="meridian-inline-comment-delim" aria-hidden>
            {openDelim}
          </span>
          <span className={cn("meridian-comment-block-preview", !firstLine && "italic opacity-70")}>
            {firstLine || t`Empty comment`}
          </span>
          {lineCount > 1 ? (
            <span className="meridian-comment-block-lines">{t`${lineCount} lines`}</span>
          ) : null}
        </button>
      ) : null}

      <div
        className={cn(
          "meridian-comment-block-expanded",
          !expanded && "meridian-comment-block-content-hidden",
        )}
      >
        <div
          className="meridian-comment-block-live"
          data-open-delim={`${openDelim} `}
          data-close-delim={` ${closeDelim}`}
        >
          <NodeViewContent className="meridian-comment-block-body" />
        </div>
        <span className="meridian-comment-block-actions" contentEditable={false}>
          {display !== "expanded" ? (
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={handleCollapse}
              className="meridian-comment-block-icon-btn"
              aria-label={t`Collapse comment`}
              title={t`Collapse comment`}
            >
              <ChevronUp className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : null}
          {editorState.isEditable ? (
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={handleDelete}
              className="meridian-comment-block-icon-btn"
              aria-label={t`Delete comment`}
              title={t`Delete comment`}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : null}
        </span>
      </div>
    </NodeViewWrapper>
  );
}
