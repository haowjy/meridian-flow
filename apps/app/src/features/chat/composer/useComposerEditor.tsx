import { t } from "@lingui/core/macro";
import type { AnyExtension, Editor } from "@tiptap/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import type { EditorProps } from "@tiptap/pm/view";
import { ReactNodeViewRenderer, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Maximize2, Minimize2 } from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type ComposerDraftChange,
  type ComposerDraftSnapshot,
  ComposerReferenceNode,
  type ComposerSubmitEnvelope,
  composerReferenceContent,
  composerSelection,
  pickedReferenceAttrs,
  plainComposerDoc,
  restoreComposerSelection,
  serializeComposerDraft,
} from "@/client/chat-submissions/composer-document";
import { IconButton } from "@/components/ui/icon-button";
import type { DocumentReference, ReferenceTerminalRow } from "@/core/completion";
import { ChromeKernelExtension, getEditorChrome } from "@/core/editor/chrome";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import { AtReferenceExtension } from "@/core/editor/extensions/at-reference";
import { referenceDropDoor } from "@/core/editor/extensions/reference-drop";
import { LandingExtension } from "@/core/editor/landing/LandingExtension";
import { editorSuggestionHost } from "@/core/editor/suggestion-host";
import { referenceDropOptions } from "@/features/project/context/entry-drag/reference-drop-options";
import { cn } from "@/lib/utils";
import { ComposerReferenceMenu } from "./ComposerReferenceMenu";

function composerReferenceNode(schema: Schema, row: ReferenceTerminalRow): PMNode {
  return schema.nodeFromJSON(
    composerReferenceContent(
      pickedReferenceAttrs(row.action.reference, row.kind === "file" ? row.fileKind : null),
    ),
  );
}

function composerEnvelopeHasContent(envelope: ComposerSubmitEnvelope): boolean {
  return (
    envelope.text.trim().length > 0 ||
    envelope.references.length > 0 ||
    envelope.activatedSkillSlugs.length > 0
  );
}

type UseComposerEditorOptions = {
  initialDraft?: ComposerDraftSnapshot | null;
  referenceCatalog?: ReferenceBrowserCatalog | null;
  onOpenReference?: (reference: DocumentReference) => void;
  onDraftChange?: (change: ComposerDraftChange) => void;
  onDocChange?: (envelope: ComposerSubmitEnvelope) => void;
  ariaLabel: string;
  editorClassName: string;
  /** Passed directly to TipTap `autofocus`: `undefined` keeps restored selection, `false` disables autofocus. */
  autoFocus?: boolean | "start" | "end" | "all";
  editable?: boolean;
  extraExtensions?: readonly AnyExtension[];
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
    handleDOMEvents,
  } = options;
  const [initialDraft] = useState(options.initialDraft);
  const revision = useRef(initialDraft?.revision ?? 0);
  const suppressDraftChangeRef = useRef(false);
  const onOpenReferenceRef = useRef(options.onOpenReference);
  onOpenReferenceRef.current = options.onOpenReference;
  const referenceCatalogRef = useRef(referenceCatalog);
  referenceCatalogRef.current = referenceCatalog;

  const [hasContent, setHasContent] = useState(() =>
    initialDraft ? composerEnvelopeHasContent(serializeComposerDraft(initialDraft.doc)) : false,
  );
  const hasContentRef = useRef(hasContent);
  hasContentRef.current = hasContent;
  const onSubmitRef = useRef(options.onSubmit);
  onSubmitRef.current = options.onSubmit;
  const [expanded, setExpanded] = useState(false);
  const [multiline, setMultiline] = useState(false);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ hardBreak: {}, dropcursor: false }),
      ChromeKernelExtension,
      ComposerReferenceNode.extend({
        addNodeView: () =>
          ReactNodeViewRenderer(
            (nodeProps) => (
              <ComposerReferenceMenu
                {...nodeProps}
                readRuntime={() => ({
                  onOpen: onOpenReferenceRef.current,
                  catalog: referenceCatalogRef.current,
                })}
              />
            ),
            { update: ({ oldNode, newNode }) => oldNode.eq(newNode) },
          ),
      }),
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
        entries: referenceDropDoor(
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
      }),
      ...(extraExtensions ?? []),
    ],
    content: initialDraft?.doc ?? { type: "doc", content: [{ type: "paragraph" }] },
    autofocus: autoFocus,
    editable,
    editorProps: {
      handleDOMEvents,
      attributes: {
        "aria-label": ariaLabel,
        class: editorClassName,
      },
    },
    onFocus: () => options.onFocus?.(),
    onBlur: () => options.onBlur?.(),
    onTransaction: ({ editor: current, transaction }) => {
      if (!transaction.docChanged) return;
      revision.current += 1;
      const envelope = serializeComposerDraft(
        current.getJSON(),
        revision.current,
        composerSelection(current.state.selection),
      );
      const nextHasContent = composerEnvelopeHasContent(envelope);
      hasContentRef.current = nextHasContent;
      setHasContent(nextHasContent);
      options.onDocChange?.(envelope);
      if (!suppressDraftChangeRef.current)
        options.onDraftChange?.({ text: envelope.text, snapshot: envelope.draft });
    },
  });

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
      if (!editor || (event.target as Element).closest(".ProseMirror, button, input, [role]"))
        return;
      event.preventDefault();
      editor.commands.focus("end", { scrollIntoView: false });
    },
    [editor],
  );

  const serialize = useCallback((): ComposerSubmitEnvelope | null => {
    if (!editor || editor.isDestroyed) return null;
    return serializeComposerDraft(
      editor.getJSON(),
      revision.current,
      composerSelection(editor.state.selection),
    );
  }, [editor]);

  const snapshot = useCallback((): ComposerDraftSnapshot => {
    const envelope = serialize();
    if (!envelope) {
      return {
        revision: revision.current,
        doc: plainComposerDoc(""),
        selection: { anchor: 1, head: 1 },
        ownedUploads: [],
      };
    }
    return envelope.draft;
  }, [serialize]);

  const clear = useCallback(
    (clearOptions?: { suppressDraftChange?: boolean }) => {
      if (!editor || editor.isDestroyed) return;
      if (clearOptions?.suppressDraftChange) suppressDraftChangeRef.current = true;
      editor.commands.clearContent(true);
      if (clearOptions?.suppressDraftChange) suppressDraftChangeRef.current = false;
      setExpanded(false);
    },
    [editor],
  );

  return {
    editor,
    initialDraft,
    editorEmpty,
    hasContent,
    hasContentRef,
    revision,
    suppressDraftChangeRef,
    serialize,
    snapshot,
    clear,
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
      label={expanded ? t`Collapse message box` : t`Expand message box`}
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
