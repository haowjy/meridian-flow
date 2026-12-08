import { t } from "@lingui/core/macro";
import type { AnyExtension } from "@tiptap/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import type { EditorProps } from "@tiptap/pm/view";
import { ReactNodeViewRenderer, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import type { DocumentReference, ReferenceTerminalRow } from "@/core/completion";
import { ChromeKernelExtension } from "@/core/editor/chrome";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import { AtReferenceExtension } from "@/core/editor/extensions/at-reference";
import { referenceDropDoor } from "@/core/editor/extensions/reference-drop";
import { LandingExtension } from "@/core/editor/landing/LandingExtension";
import { editorSuggestionHost } from "@/core/editor/suggestion-host";
import { referenceDropOptions } from "@/features/project/context/entry-drag/reference-drop-options";
import { ComposerReferenceMenu } from "./ComposerReferenceMenu";
import { useLiveReferences } from "./useLiveReferences";

export function composerReferenceNode(schema: Schema, row: ReferenceTerminalRow): PMNode {
  return schema.nodeFromJSON(
    composerReferenceContent(
      pickedReferenceAttrs(row.action.reference, row.kind === "file" ? row.fileKind : null),
    ),
  );
}

export function composerEnvelopeHasContent(envelope: ComposerSubmitEnvelope): boolean {
  return (
    envelope.text.trim().length > 0 ||
    envelope.references.length > 0 ||
    envelope.activatedSkillSlugs.length > 0
  );
}

export type UseComposerEditorOptions = {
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
  const onDraftChangeRef = useRef(options.onDraftChange);
  onDraftChangeRef.current = options.onDraftChange;
  const onDocChangeRef = useRef(options.onDocChange);
  onDocChangeRef.current = options.onDocChange;
  const onFocusRef = useRef(options.onFocus);
  onFocusRef.current = options.onFocus;
  const onBlurRef = useRef(options.onBlur);
  onBlurRef.current = options.onBlur;

  const [hasContent, setHasContent] = useState(() =>
    initialDraft ? composerEnvelopeHasContent(serializeComposerDraft(initialDraft.doc)) : false,
  );
  const hasContentRef = useRef(hasContent);
  hasContentRef.current = hasContent;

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
    onFocus: () => onFocusRef.current?.(),
    onBlur: () => onBlurRef.current?.(),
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
      onDocChangeRef.current?.(envelope);
      if (!suppressDraftChangeRef.current)
        onDraftChangeRef.current?.({ text: envelope.text, snapshot: envelope.draft });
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

  useLiveReferences(editor, initialDraft, referenceCatalog);

  useLayoutEffect(() => {
    if (editor && initialDraft) restoreComposerSelection(editor, initialDraft.selection);
  }, [editor, initialDraft]);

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
    },
    [editor],
  );

  return {
    editor,
    editorEmpty,
    hasContent,
    hasContentRef,
    revision,
    suppressDraftChangeRef,
    serialize,
    snapshot,
    clear,
  };
}
