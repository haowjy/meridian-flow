import { t } from "@lingui/core/macro";
import { parseLinkRef, resolveDocumentHref, storedHref } from "@meridian/contracts";
import { filetypeForPath } from "@meridian/contracts/protocol";
import { formatMarkdownLink } from "@meridian/markup/links";
import { imageCapable } from "@meridian/thread-client";
import { useQueryClient } from "@tanstack/react-query";
import { type AnyExtension, type Editor, Extension } from "@tiptap/core";
import { Fragment, type Node as PMNode, type Schema, Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorProps } from "@tiptap/pm/view";
import { useEditor, useEditorState } from "@tiptap/react";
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
  ComposerReferenceNode,
  composerDocHasContent,
  composerReferenceContent,
  composerSelection,
  isCatalogRowImageCapable,
  pickedRowReference,
  plainComposerDoc,
  restoreComposerSelection,
  snapshotComposerDraft,
} from "@/client/chat-submissions/composer-document";
import { IconButton } from "@/components/ui/icon-button";
import type { ReferenceTerminalRow } from "@/core/completion";
import { ChromeKernelExtension, getEditorChrome } from "@/core/editor/chrome";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import { AtReferenceExtension } from "@/core/editor/extensions/at-reference";
import { referenceDropDoor } from "@/core/editor/extensions/reference-drop";
import { SelectionHighlightExtension } from "@/core/editor/extensions/selection-highlight";
import type { DropDoor } from "@/core/editor/landing/drop-plan";
import { LandingExtension } from "@/core/editor/landing/LandingExtension";
import { LinkSurfaceExtension } from "@/core/editor/links";
import { editorSuggestionHost } from "@/core/editor/suggestion-host";
import { referenceDropOptions } from "@/features/project/context/entry-drag/reference-drop-options";
import { cn } from "@/lib/utils";
import { createComposerUploadMediaSlot, isUploadUri } from "../attachments";
import { type OpenComposerReference, useComposerLinkRuntime } from "./useComposerLinkRuntime";
import { useLiveReferences } from "./useLiveReferences";

const EMPTY_COMPOSER_DOC = { type: "doc", content: [{ type: "paragraph" }] };

export function composerReferenceNode(schema: Schema, row: ReferenceTerminalRow): PMNode {
  return schema.nodeFromJSON(composerReferenceContent(pickedRowReference(row)));
}

const composerPasteKey = new PluginKey("composerReferencePaste");

/**
 * A composer pill always carries a `doc:` or `folder:` id. On paste, resolve
 * address-only and ahead links through the catalog, derive `imageCapable` once
 * from the catalog, and turn anything that can't be resolved into plain text.
 */
function normalizePastedComposerSlice(
  slice: Slice,
  schema: Schema,
  catalog: ReferenceBrowserCatalog | null,
): Slice {
  let changed = false;
  const mapNode = (node: PMNode): PMNode | null => {
    if (node.type.name === "reference") {
      const href = String(node.attrs.href ?? "");
      const label = String(node.attrs.label ?? "");
      const parsedRef = parseLinkRef(node.attrs.ref);
      const resolved = href ? resolveDocumentHref(href, null) : null;
      if (parsedRef?.kind === "doc" || parsedRef?.kind === "folder") {
        const row = catalog?.resolveReference(
          parsedRef.kind === "doc"
            ? { kind: "file", id: parsedRef.documentId }
            : { kind: "folder", id: parsedRef.folderId },
        );
        const nextImageCapable = row
          ? isCatalogRowImageCapable(row)
          : resolved && isUploadUri(resolved.uri)
            ? imageCapable(filetypeForPath(resolved.uri))
            : Boolean(node.attrs.imageCapable);
        if (
          Boolean(node.attrs.imageCapable) === nextImageCapable &&
          (node.attrs.uploadIntakeId ?? null) === null
        )
          return node;
        changed = true;
        return node.type.create(
          { ...node.attrs, imageCapable: nextImageCapable, uploadIntakeId: null },
          node.content,
          node.marks,
        );
      }
      changed = true;
      const row = resolved ? catalog?.resolveUri?.(resolved.uri) : null;
      if (row) {
        const target = row.action.reference;
        return node.type.create(
          {
            href: storedHref({ kind: target.kind, uri: target.uri }, ""),
            ref:
              target.kind === "folder" ? `folder:${target.folderId}` : `doc:${target.documentId}`,
            title: typeof node.attrs.title === "string" ? node.attrs.title : null,
            label: label || target.label,
            imageCapable: isCatalogRowImageCapable(row),
            uploadIntakeId: null,
          },
          null,
          node.marks,
        );
      }
      const plain = href ? formatMarkdownLink(label || href, href) : label;
      return plain ? schema.text(plain, node.marks) : null;
    }
    if (node.isLeaf) return node;
    const children: PMNode[] = [];
    node.content.forEach((child) => {
      const mapped = mapNode(child);
      if (mapped) children.push(mapped);
    });
    return node.type.create(node.attrs, Fragment.fromArray(children), node.marks);
  };
  const nodes: PMNode[] = [];
  slice.content.forEach((node) => {
    const mapped = mapNode(node);
    if (mapped) nodes.push(mapped);
  });
  return changed ? new Slice(Fragment.fromArray(nodes), slice.openStart, slice.openEnd) : slice;
}

type UseComposerEditorOptions = {
  initialDraft?: ComposerDraftSnapshot | null;
  referenceCatalog?: ReferenceBrowserCatalog | null;
  uploadProjectId?: string | null;
  onOpenReference?: OpenComposerReference;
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
    uploadProjectId = null,
    ariaLabel,
    editorClassName,
    autoFocus,
    editable = true,
    extraExtensions,
    skillDoor,
    handleDOMEvents,
  } = options;
  const queryClient = useQueryClient();
  const [initialDraft] = useState(options.initialDraft);
  const revision = useRef(initialDraft?.revision ?? 0);
  const suppressDraftChangeRef = useRef(false);
  const onOpenReferenceRef = useRef(options.onOpenReference);
  onOpenReferenceRef.current = options.onOpenReference;
  const uploadProjectIdRef = useRef(uploadProjectId);
  uploadProjectIdRef.current = uploadProjectId;
  const referenceCatalogRef = useRef(referenceCatalog);
  referenceCatalogRef.current = referenceCatalog;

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
    const mediaSlot = createComposerUploadMediaSlot({
      queryClient,
      projectId: () => uploadProjectIdRef.current,
    });
    const ComposerPasteExtension = Extension.create({
      name: "composerReferencePaste",
      addProseMirrorPlugins() {
        return [
          new Plugin({
            key: composerPasteKey,
            props: {
              transformPasted: (slice, view) =>
                view.dragging
                  ? slice
                  : normalizePastedComposerSlice(
                      slice,
                      view.state.schema,
                      referenceCatalogRef.current,
                    ),
            },
          }),
        ];
      },
    });
    return [
      StarterKit.configure({ hardBreak: {}, dropcursor: false }),
      ChromeKernelExtension,
      ComposerReferenceNode.configure({ mediaSlot }),
      LinkSurfaceExtension,
      ComposerPasteExtension,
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
  }, [entriesDoor, extraExtensions, queryClient, skillDoor]);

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

  const readOnOpenReference = useCallback(() => onOpenReferenceRef.current, []);
  useComposerLinkRuntime({
    editor,
    catalog: referenceCatalog,
    projectId: uploadProjectId,
    onOpenReference: readOnOpenReference,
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
