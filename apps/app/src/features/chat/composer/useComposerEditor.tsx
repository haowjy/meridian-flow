import { t } from "@lingui/core/macro";
import type { AnyExtension, Editor } from "@tiptap/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import type { EditorProps } from "@tiptap/pm/view";
import { ReactNodeViewRenderer, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Maximize2, Minimize2 } from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ComposerDraftChange,
  type ComposerDraftRevision,
  type ComposerDraftSnapshot,
  type ComposerReferenceAttrs,
  ComposerReferenceNode,
  composerDocHasContent,
  composerReferenceContent,
  composerSelection,
  pickedRowAttrs,
  plainComposerDoc,
  restoreComposerSelection,
  snapshotComposerDraft,
} from "@/client/chat-submissions/composer-document";
import { IconButton } from "@/components/ui/icon-button";
import type { DocumentReference, ReferenceTerminalRow } from "@/core/completion";
import { ChromeKernelExtension, getEditorChrome } from "@/core/editor/chrome";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import { AtReferenceExtension } from "@/core/editor/extensions/at-reference";
import { referenceDropDoor } from "@/core/editor/extensions/reference-drop";
import { SelectionHighlightExtension } from "@/core/editor/extensions/selection-highlight";
import type { DropDoor } from "@/core/editor/landing/drop-plan";
import { loneInlinePill } from "@/core/editor/landing/inline-snap";
import { LandingExtension } from "@/core/editor/landing/LandingExtension";
import { editorSuggestionHost } from "@/core/editor/suggestion-host";
import { referenceDropOptions } from "@/features/project/context/entry-drag/reference-drop-options";
import { useReferenceDragStart } from "@/features/project/context/entry-drag/reference-source";
import { cn } from "@/lib/utils";
import { ComposerReferenceMenu } from "./ComposerReferenceMenu";
import { useLiveReferences } from "./useLiveReferences";

const EMPTY_COMPOSER_DOC = { type: "doc", content: [{ type: "paragraph" }] };

export function composerReferenceNode(schema: Schema, row: ReferenceTerminalRow): PMNode {
  return schema.nodeFromJSON(composerReferenceContent(pickedRowAttrs(row)));
}

type UseComposerEditorOptions = {
  initialDraft?: ComposerDraftSnapshot | null;
  referenceCatalog?: ReferenceBrowserCatalog | null;
  onOpenReference?: (reference: DocumentReference) => void;
  onDraftChange?: (change: ComposerDraftChange) => void;
  onDocChange?: () => void;
  ariaLabel: string;
  editorClassName: string;
  /** Passed directly to TipTap `autofocus`: `undefined` keeps restored selection, `false` disables autofocus. */
  autoFocus?: boolean | "start" | "end" | "all";
  editable?: boolean;
  extraExtensions?: readonly AnyExtension[];
  skillDoor?: DropDoor;
  handleDOMEvents?: EditorProps["handleDOMEvents"];
  onFocus?: () => void;
  onBlur?: () => void;
  /** Enter sends, or only Mod-Enter while the box is expanded; not called mid-composition. */
  onSubmit: () => void;
};

export function useComposerEditor(options: UseComposerEditorOptions) {
  const {
    referenceCatalog = null,
    ariaLabel,
    editorClassName,
    autoFocus,
    editable = true,
    extraExtensions,
    skillDoor,
    handleDOMEvents,
  } = options;
  const [initialDraft] = useState(options.initialDraft);
  const revision = useRef(initialDraft?.revision ?? 0);
  const suppressDraftChangeRef = useRef(false);
  const onOpenReferenceRef = useRef(options.onOpenReference);
  onOpenReferenceRef.current = options.onOpenReference;
  const startDrag = useReferenceDragStart();
  const startDragRef = useRef(startDrag);
  startDragRef.current = startDrag;
  const referenceCatalogRef = useRef(referenceCatalog);
  referenceCatalogRef.current = referenceCatalog;
  const catalogSubscribers = useRef(new Set<() => void>());
  useEffect(() => {
    const notify = () => {
      for (const listener of [...catalogSubscribers.current]) listener();
    };
    notify();
    return referenceCatalog?.port.subscribe(notify);
  }, [referenceCatalog]);

  const [hasContent, setHasContent] = useState(() =>
    initialDraft ? composerDocHasContent(initialDraft.doc) : false,
  );
  const hasContentRef = useRef(hasContent);
  hasContentRef.current = hasContent;
  const onSubmitRef = useRef(options.onSubmit);
  onSubmitRef.current = options.onSubmit;
  const [expanded, setExpanded] = useState(false);
  const [multiline, setMultiline] = useState(false);

  const entriesDoor = useMemo(
    () =>
      referenceDropDoor(
        referenceDropOptions({
          catalog: () => {
            const catalog = referenceCatalogRef.current;
            return catalog && { ...catalog, referenceNode: composerReferenceNode };
          },
          labels: {
            accept: t`Mention`,
            unavailable: t`Can’t mention that here`,
            code: t`This part of the message can’t hold mentions`,
          },
        }),
      ),
    [],
  );

  const extensions = useMemo(() => {
    const subscribeCatalog = (listener: () => void) => {
      catalogSubscribers.current.add(listener);
      return () => {
        catalogSubscribers.current.delete(listener);
      };
    };
    const readRuntime = () => ({
      onOpen: onOpenReferenceRef.current,
      catalog: referenceCatalogRef.current,
      subscribeCatalog,
    });
    return [
      StarterKit.configure({ hardBreak: {}, dropcursor: false }),
      ChromeKernelExtension,
      ComposerReferenceNode.extend({
        addNodeView: () =>
          ReactNodeViewRenderer(
            (nodeProps) => <ComposerReferenceMenu {...nodeProps} readRuntime={readRuntime} />,
            {
              attrs: { "data-link-chip-slot": "", "data-drag-handle": "" },
              update: ({ oldNode, newNode }) => oldNode.eq(newNode),
            },
          ),
        addProseMirrorPlugins() {
          return [
            ...(this.parent?.() ?? []),
            new Plugin({
              view: (view) => {
                // Announce dragged composer references to other drop targets after ProseMirror's
                // own dragstart has populated `view.dragging`, so drops back into this composer
                // move the node instead of inserting a duplicate.
                const announceDrag = (event: DragEvent) => {
                  if (!view.dragging || !startDragRef.current) return;
                  const dragged = loneInlinePill(view.dragging.slice);
                  if (dragged?.type.name !== "composerReference") return;
                  const reference = dragged.attrs.reference as ComposerReferenceAttrs | null;
                  if (!reference) return;
                  startDragRef.current(event, {
                    ref:
                      reference.kind === "folder"
                        ? { kind: "folder", id: reference.folderId }
                        : { kind: "file", id: reference.documentId },
                    name: reference.displayText ?? reference.label,
                  });
                };
                view.dom.addEventListener("dragstart", announceDrag);
                return {
                  destroy() {
                    view.dom.removeEventListener("dragstart", announceDrag);
                  },
                };
              },
            }),
          ];
        },
      }),
      SelectionHighlightExtension,
      AtReferenceExtension.configure({
        catalog: () => {
          const catalog = referenceCatalogRef.current;
          if (!catalog) return null;
          return {
            ...catalog,
            referenceNode: composerReferenceNode,
          };
        },
        suggestionHost: (current) => editorSuggestionHost(current, "prose"),
      }),
      LandingExtension.configure({
        entries: entriesDoor,
        skill: skillDoor,
      }),
      ...(extraExtensions ?? []),
    ];
  }, [entriesDoor, extraExtensions, skillDoor]);

  const editorProps = useMemo<EditorProps>(
    () => ({
      handleDOMEvents,
      attributes: {
        "aria-label": ariaLabel,
        class: editorClassName,
      },
    }),
    [handleDOMEvents, ariaLabel, editorClassName],
  );

  const editor = useEditor({
    extensions,
    content: initialDraft?.doc ?? EMPTY_COMPOSER_DOC,
    autofocus: autoFocus,
    editable,
    editorProps,
    onFocus: () => options.onFocus?.(),
    onBlur: () => options.onBlur?.(),
    onTransaction: ({ editor: current, transaction }) => {
      if (!transaction.docChanged) return;
      revision.current += 1;
      const doc = current.getJSON();
      const nextHasContent = composerDocHasContent(doc);
      hasContentRef.current = nextHasContent;
      setHasContent(nextHasContent);
      options.onDocChange?.();
      if (!suppressDraftChangeRef.current) {
        options.onDraftChange?.({
          snapshot: snapshotComposerDraft(
            doc,
            revision.current,
            composerSelection(current.state.selection),
          ),
          hasContent: nextHasContent,
        });
      }
    },
  });

  useLiveReferences(editor, referenceCatalog);

  useEffect(() => {
    if (editor && !editor.isDestroyed && editor.isEditable !== editable) {
      editor.setEditable(editable, false);
    }
  }, [editor, editable]);

  const editorEmpty = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor || editor.view.composing) return false;
      const { doc, storedMarks } = editor.state;
      if (storedMarks && storedMarks.length > 0) return false;
      const only = doc.childCount === 1 ? doc.firstChild : null;
      return only?.type.name === "paragraph" && only.childCount === 0;
    },
  });

  useLayoutEffect(() => {
    if (editor && initialDraft) restoreComposerSelection(editor, initialDraft.selection);
  }, [editor, initialDraft]);

  useEffect(() => {
    const chrome = getEditorChrome(editor);
    if (!chrome) return;
    const send = () => {
      if (editor?.view.composing) return false;
      onSubmitRef.current();
      return true;
    };
    return chrome.registerKeymap({
      id: "composer-submit",
      scope: "document",
      bindings: expanded ? { "Mod-Enter": send } : { Enter: send, "Mod-Enter": send },
    });
  }, [editor, expanded]);

  useEffect(() => {
    const dom = editor?.view.dom;
    if (!editor || !dom) return;
    const measure = () => {
      if (editor.isDestroyed) return;
      const doc = editor.state.doc;
      let hasBreak = doc.childCount > 1;
      if (!hasBreak) {
        doc.descendants((node) => {
          if (node.type.name === "hardBreak") {
            hasBreak = true;
            return false;
          }
          return true;
        });
      }
      const style = getComputedStyle(dom);
      const lineHeight = Number.parseFloat(style.lineHeight) || 24;
      const padY =
        (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
      setMultiline(hasBreak || dom.scrollHeight > lineHeight * 1.6 + padY);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dom);
    editor.on("update", measure);
    return () => {
      observer.disconnect();
      editor.off("update", measure);
    };
  }, [editor]);

  // A click on the box's padding or gaps puts the caret at the end, as a click on blank text would.
  const focusFromFrame = useCallback(
    (event: ReactMouseEvent) => {
      if (
        !editor ||
        event.button !== 0 ||
        !(event.target instanceof Element) ||
        !event.currentTarget.contains(event.target)
      ) {
        return;
      }
      const hit = event.target.closest(
        ".ProseMirror, button, input, textarea, select, a, label, [role]",
      );
      if (hit && event.currentTarget.contains(hit)) return;
      event.preventDefault();
      editor.commands.focus("end", { scrollIntoView: false });
    },
    [editor],
  );

  const readHasContent = useCallback(() => hasContentRef.current, []);

  const snapshot = useCallback((): ComposerDraftSnapshot => {
    if (!editor || editor.isDestroyed) {
      return {
        revision: revision.current,
        doc: plainComposerDoc(""),
        selection: { anchor: 1, head: 1 },
        ownedUploads: [],
      };
    }
    return snapshotComposerDraft(
      editor.getJSON(),
      revision.current,
      composerSelection(editor.state.selection),
    );
  }, [editor]);

  const clear = useCallback(
    (clearOptions?: { ifRevision?: ComposerDraftRevision; suppressDraftChange?: boolean }) => {
      if (!editor || editor.isDestroyed) return false;
      if (clearOptions?.ifRevision !== undefined && revision.current !== clearOptions.ifRevision) {
        return false;
      }
      if (clearOptions?.suppressDraftChange) suppressDraftChangeRef.current = true;
      try {
        editor.commands.clearContent(true);
      } finally {
        if (clearOptions?.suppressDraftChange) suppressDraftChangeRef.current = false;
      }
      setExpanded(false);
      return true;
    },
    [editor],
  );

  const runSilent = useCallback((fn: () => void, nextRevision?: ComposerDraftRevision) => {
    suppressDraftChangeRef.current = true;
    try {
      fn();
    } finally {
      suppressDraftChangeRef.current = false;
    }
    if (nextRevision !== undefined) revision.current = nextRevision;
  }, []);

  return {
    editor,
    dropDoors: { entries: entriesDoor, skill: skillDoor },
    editorEmpty,
    hasContent,
    readHasContent,
    snapshot,
    clear,
    runSilent,
    expanded,
    setExpanded,
    multiline,
    focusFromFrame,
  };
}

/** Shown once the text runs past one line; expanding makes the box tall and Enter a newline. */
export function ComposerExpandButton({
  editor,
  expanded,
  multiline,
  onExpandedChange,
  size = "sm",
  className,
}: {
  editor: Editor | null;
  expanded: boolean;
  multiline: boolean;
  onExpandedChange: (expanded: boolean) => void;
  size?: "xs" | "sm";
  className?: string;
}) {
  if (!multiline && !expanded) return null;
  return (
    <IconButton
      type="button"
      variant="ghost"
      size={size}
      className={cn("text-muted-foreground", className)}
      label={expanded ? t`Collapse` : t`Expand`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        onExpandedChange(!expanded);
        editor?.commands.focus(undefined, { scrollIntoView: false });
      }}
    >
      {expanded ? <Minimize2 /> : <Maximize2 />}
    </IconButton>
  );
}
