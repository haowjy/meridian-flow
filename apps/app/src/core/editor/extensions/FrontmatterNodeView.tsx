import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { readFrontmatter } from "@meridian/markup/frontmatter";
import { TextSelection } from "@tiptap/pm/state";
import {
  NodeViewContent,
  type NodeViewProps,
  NodeViewWrapper,
  useEditorState,
} from "@tiptap/react";
import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSpacePropertySuggestions } from "@/client/query/useSpacePropertySuggestions";
import {
  PropertiesForm,
  type PropertiesWrite,
  type PropertyEntry,
} from "@/components/properties/PropertiesForm";
import { PropertiesReviewView } from "@/components/properties/PropertiesReviewView";
import { endUndoStep } from "@/core/editor/editor-history";
import { writeFrontmatterProperties } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import { frontmatterUiKey } from "./frontmatter-ui";
import { isVisibleReview, reviewChangesKey } from "./review-changes/ReviewChangesExtension";
import { blockText, type ReviewParagraph } from "./review-changes/review-rows";

export function FrontmatterNodeView({ node, editor, getPos, extension }: NodeViewProps) {
  const projectId = (extension.options as { projectId?: string } | undefined)?.projectId;
  const blockId = typeof node.attrs.id === "string" ? node.attrs.id : undefined;

  const uiState = useEditorState({
    editor,
    selector: ({ editor: target }) => {
      const ui = frontmatterUiKey.getState(target.state);
      const review = reviewChangesKey.getState(target.state);
      const inReview = isVisibleReview(review?.config);
      let reviewParagraph: ReviewParagraph | null = null;
      if (review && inReview && blockId) {
        for (const row of review.rows) {
          const found = row.paragraphs.find((p) => p.id === blockId);
          if (found) {
            reviewParagraph = found;
            break;
          }
        }
      }
      return {
        openToken: ui?.openToken ?? 0,
        addToken: ui?.addToken ?? 0,
        inReview,
        reviewParagraph,
        isEditable: target.isEditable,
      };
    },
  });

  const startAddingOnMount = node.textContent.trim() === "" && uiState.addToken > 0;
  const [open, setOpen] = useState(startAddingOnMount);
  const [addRequested, setAddRequested] = useState(startAddingOnMount);
  const [focusFirstToken, setFocusFirstToken] = useState(0);
  const firstFocusRef = useRef<HTMLElement | null>(null);
  const lastOpenTokenRef = useRef(uiState.openToken);
  const lastAddTokenRef = useRef(uiState.addToken);

  const read = useMemo(() => readFrontmatter(node.textContent), [node.textContent]);
  const entries = useMemo<readonly PropertyEntry[]>(
    () => (read.readable ? read.entries.map((entry) => [entry.key, entry.value] as const) : []),
    [read],
  );
  const keyPreview = useMemo(
    () => (read.readable ? read.entries.map((entry) => entry.key).join(", ") : ""),
    [read],
  );

  const hasReviewDiff = uiState.inReview && uiState.reviewParagraph !== null;
  const effectiveOpen = open || hasReviewDiff;
  const editable = uiState.isEditable && !uiState.inReview;

  const suggestions = useSpacePropertySuggestions(projectId, effectiveOpen && editable);

  useEffect(() => {
    if (uiState.openToken !== lastOpenTokenRef.current) {
      lastOpenTokenRef.current = uiState.openToken;
      setOpen(true);
      setFocusFirstToken((current) => current + 1);
    }
  }, [uiState.openToken]);

  useEffect(() => {
    if (focusFirstToken > 0 && open) {
      firstFocusRef.current?.focus();
    }
  }, [focusFirstToken, open]);

  useEffect(() => {
    if (uiState.addToken !== lastAddTokenRef.current) {
      lastAddTokenRef.current = uiState.addToken;
      setOpen(true);
      setAddRequested(true);
    }
  }, [uiState.addToken]);

  const writeProperties = useCallback<PropertiesWrite>(
    (build, { discrete = true } = {}) => {
      if (!editor.isEditable || editor.isDestroyed) return false;
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof pos !== "number") return false;
      const currentNode = editor.state.doc.nodeAt(pos);
      if (currentNode?.type.name !== "frontmatter") return false;
      const currentRead = readFrontmatter(currentNode.textContent);
      if (!currentRead.readable) return false;
      const currentEntries: PropertyEntry[] = currentRead.entries.map((entry) => [
        entry.key,
        entry.value,
      ]);
      const changes = build(currentEntries);
      const splices = writeFrontmatterProperties(currentNode.textContent, changes);
      if (!splices) return false;
      if (splices.length === 0) return true;
      if (discrete) endUndoStep(editor.state);
      const tr = editor.state.tr;
      // Last splice first, so each one's offsets still point into the unchanged text before it.
      for (const { from, to, insert } of [...splices].sort((a, b) => b.from - a.from)) {
        tr.replaceWith(pos + 1 + from, pos + 1 + to, insert ? editor.schema.text(insert) : []);
      }
      editor.view.dispatch(tr);
      if (discrete) endUndoStep(editor.state);
      return true;
    },
    [editor, getPos],
  );

  const focusBodyStart = useCallback(() => {
    if (editor.isDestroyed) return;
    const pos = typeof getPos === "function" ? getPos() : undefined;
    const targetPos = typeof pos === "number" ? pos + node.nodeSize : 0;
    const clamped = Math.min(targetPos, editor.state.doc.content.size);
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(clamped))),
    );
    editor.view.focus();
  }, [editor, getPos, node.nodeSize]);

  const removeBlock = useCallback(() => {
    if (!editor.isEditable || editor.isDestroyed) return;
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof pos !== "number") return;
    const currentNode = editor.state.doc.nodeAt(pos);
    if (currentNode?.type.name !== "frontmatter") return;
    endUndoStep(editor.state);
    editor.view.dispatch(editor.state.tr.delete(pos, pos + currentNode.nodeSize));
    endUndoStep(editor.state);
    editor.view.focus();
  }, [editor, getPos]);

  const cancelEmptyAdd = useCallback(() => {
    if (node.textContent.trim() === "") {
      removeBlock();
    } else {
      focusBodyStart();
    }
  }, [focusBodyStart, node.textContent, removeBlock]);

  const reviewBeforeText =
    uiState.reviewParagraph?.reference?.kind === "text"
      ? blockText(uiState.reviewParagraph.reference)
      : null;

  return (
    <NodeViewWrapper
      as="section"
      contentEditable={false}
      data-frontmatter-block=""
      data-block-id={blockId}
      aria-label={t`Properties`}
      className="@container/frontmatter mb-4 rounded-md border border-border-subtle bg-ink-fill/40 select-none"
    >
      <NodeViewContent as="div" className="hidden" aria-hidden="true" />
      <button
        type="button"
        aria-expanded={effectiveOpen}
        onClick={() => {
          if (!hasReviewDiff) setOpen((current) => !current);
        }}
        className="focus-ring flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
            effectiveOpen && "rotate-90",
          )}
        />
        <span className={cn("shrink-0 font-medium", effectiveOpen && "text-foreground/90")}>
          <Trans>Properties</Trans>
        </span>
        {!effectiveOpen && keyPreview ? (
          <span className="min-w-0 truncate font-normal text-muted-foreground/80">
            {keyPreview}
          </span>
        ) : null}
      </button>

      {effectiveOpen ? (
        <div className="max-h-72 overflow-y-auto border-t border-border-subtle px-2.5 py-2 max-md:max-h-none max-md:overflow-visible @max-sm/frontmatter:max-h-none @max-sm/frontmatter:overflow-visible">
          {hasReviewDiff ? (
            <PropertiesReviewView beforeText={reviewBeforeText} afterText={node.textContent} />
          ) : !read.readable ? (
            <p className="px-1 py-1 text-xs text-muted-foreground">
              <Trans>These properties can't be edited here. An Agent can change them.</Trans>
            </p>
          ) : (
            <PropertiesForm
              editor={editor}
              entries={entries}
              editable={editable}
              allowRename={true}
              suggestions={suggestions}
              consumeAddRequest={addRequested ? () => setAddRequested(false) : undefined}
              firstFocusRef={(el) => {
                firstFocusRef.current = el;
              }}
              onCancelEmptyAdd={cancelEmptyAdd}
              onRemoveLast={removeBlock}
              onExitDown={focusBodyStart}
              onExitEscape={focusBodyStart}
              write={writeProperties}
            />
          )}
        </div>
      ) : null}
    </NodeViewWrapper>
  );
}
