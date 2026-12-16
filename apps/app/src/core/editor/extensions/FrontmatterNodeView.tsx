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
import {
  type ComponentType,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSpaceProperties } from "@/client/query/useSpaceProperties";
import {
  PropertiesForm,
  type PropertiesFormHandle,
  type PropertiesWrite,
  type PropertyEntry,
} from "@/components/properties/PropertiesForm";
import { PropertiesReviewView } from "@/components/properties/PropertiesReviewView";
import { OWN_CONTEXT_MENU_ATTRIBUTES } from "@/core/editor/chrome";
import { endUndoStep } from "@/core/editor/editor-history";
import { writeFrontmatterProperties } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import { type FrontmatterUiAction, frontmatterUiKey } from "./frontmatter-ui";
import { RawYamlRepair } from "./RawYamlRepair";
import { isVisibleReview, reviewChangesKey } from "./review-changes/ReviewChangesExtension";
import { blockText, type ReviewParagraph } from "./review-changes/review-rows";

export const FrontmatterFormContext = createContext<ComponentType<NodeViewProps> | null>(null);

export const frontmatterFormClass =
  "m-0 min-w-0 max-h-72 overflow-y-auto border-0 border-t border-border-subtle px-2.5 py-2 max-md:max-h-none max-md:overflow-visible @max-sm/frontmatter:max-h-none @max-sm/frontmatter:overflow-visible";

export function FrontmatterDisclosure({
  open,
  onToggle,
  summary,
  variant = "card",
}: {
  open: boolean;
  onToggle: () => void;
  summary?: ReactNode;
  variant?: "card" | "plain";
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        "focus-ring flex w-full cursor-pointer items-center gap-2 rounded-md text-left text-xs text-muted-foreground transition-colors hover:text-foreground max-md:min-h-10 coarse:min-h-10",
        variant === "plain" ? "px-1.5 py-1 hover:bg-ink-fill/60" : "px-3 py-1.5",
      )}
    >
      <ChevronRight
        aria-hidden
        className={cn(
          "size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
          open && "rotate-90",
        )}
      />
      <span className={cn("shrink-0 font-medium", open && "text-foreground/90")}>
        <Trans>Properties</Trans>
      </span>
      {!open && summary ? (
        <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden font-normal text-muted-foreground">
          {summary}
        </span>
      ) : null}
    </button>
  );
}

export function FrontmatterNodeView(props: NodeViewProps) {
  const Form = useContext(FrontmatterFormContext);
  const blockId = typeof props.node.attrs.id === "string" ? props.node.attrs.id : undefined;
  return (
    <NodeViewWrapper
      as="section"
      contentEditable={false}
      data-frontmatter-block=""
      data-block-id={blockId}
      aria-label={t`Properties`}
      {...OWN_CONTEXT_MENU_ATTRIBUTES}
      className={cn(
        "@container/frontmatter mb-5 select-none",
        !Form && "mb-4 rounded-md border border-border-subtle bg-ink-fill/40",
      )}
    >
      <NodeViewContent as="div" className="hidden" aria-hidden="true" />
      {Form ? <Form {...props} /> : <ChapterFrontmatterForm {...props} />}
    </NodeViewWrapper>
  );
}

function ChapterFrontmatterForm({ node, editor, getPos, extension }: NodeViewProps) {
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
        uiToken: ui?.token ?? 0,
        uiAction: ui?.action ?? null,
        inReview,
        reviewParagraph,
        isEditable: target.isEditable,
      };
    },
  });

  const startAddingOnMount = node.textContent.trim() === "" && uiState.uiAction === "add";
  const [open, setOpen] = useState(startAddingOnMount);
  const [formFocused, setFormFocused] = useState(false);
  const lastTokenRef = useRef(uiState.uiToken);
  const pendingActionRef = useRef<FrontmatterUiAction | null>(startAddingOnMount ? "add" : null);
  const formHandleRef = useRef<PropertiesFormHandle | null>(null);

  const runFormAction = useCallback((action: FrontmatterUiAction) => {
    if (action === "add") formHandleRef.current?.startAdd();
    else formHandleRef.current?.focusFirst();
  }, []);

  const bindFormRef = useCallback(
    (handle: PropertiesFormHandle | null) => {
      formHandleRef.current = handle;
      if (handle && pendingActionRef.current) {
        const action = pendingActionRef.current;
        pendingActionRef.current = null;
        queueMicrotask(() => runFormAction(action));
      }
    },
    [runFormAction],
  );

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
  const showReviewDiff = hasReviewDiff && !formFocused;
  const effectiveOpen = open || showReviewDiff || formFocused;
  const editable = uiState.isEditable && !showReviewDiff;

  const suggestions = useSpaceProperties(projectId, effectiveOpen && editable);

  const formShows = read.readable && !showReviewDiff;

  useEffect(() => {
    if (uiState.uiToken === lastTokenRef.current || !uiState.uiAction) return;
    lastTokenRef.current = uiState.uiToken;
    if (formHandleRef.current) {
      runFormAction(uiState.uiAction);
      return;
    }
    // A request waits only for the form this open is about to mount, never for a later one.
    pendingActionRef.current = formShows ? uiState.uiAction : null;
    setOpen(true);
  }, [formShows, runFormAction, uiState.uiAction, uiState.uiToken]);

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
      // spliceYamlBlock returns splices sorted descending, so earlier offsets stay valid.
      for (const { from, to, insert } of splices) {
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
    <>
      <FrontmatterDisclosure
        open={effectiveOpen}
        onToggle={() => {
          if (!showReviewDiff) setOpen((current) => !current);
        }}
        summary={keyPreview}
      />
      {effectiveOpen ? (
        <fieldset
          className={frontmatterFormClass}
          onFocus={() => setFormFocused(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setFormFocused(false);
            }
          }}
        >
          {showReviewDiff ? (
            <PropertiesReviewView beforeText={reviewBeforeText} afterText={node.textContent} />
          ) : !read.readable ? (
            <RawYamlRepair
              editor={editor}
              getPos={getPos}
              text={node.textContent}
              editable={editable}
            />
          ) : (
            <PropertiesForm
              editor={editor}
              entries={entries}
              editable={editable}
              allowRename={true}
              suggestions={suggestions}
              formRef={bindFormRef}
              onCancelEmptyAdd={cancelEmptyAdd}
              onRemoveLast={removeBlock}
              onExitDown={focusBodyStart}
              onExitEscape={focusBodyStart}
              write={writeProperties}
            />
          )}
        </fieldset>
      ) : null}
    </>
  );
}
