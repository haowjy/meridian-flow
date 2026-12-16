import { t } from "@lingui/core/macro";
import {
  classifyLinkTarget,
  isInternalLinkTarget,
  parseLinkRef,
  resolveDocumentHref,
  storedHref,
} from "@meridian/contracts";
import { type AnyExtension, type Editor, Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Fragment, type Mark, type Node as PMNode, type Schema, Slice } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorProps } from "@tiptap/pm/view";
import { useEditor, useEditorState } from "@tiptap/react";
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
  type ComposerSelection,
  composerDocHasContent,
  composerReferenceContent,
  composerSelection,
  pickedRowReference,
  plainComposerDoc,
  serializeComposerText,
  snapshotComposerDraft,
} from "@/client/chat-submissions/composer-document";
import { IconButton } from "@/components/ui/icon-button";
import type { ReferenceTerminalRow } from "@/core/completion";
import { getEditorChrome } from "@/core/editor/chrome";
import { createComposerEditorExtensions } from "@/core/editor/config";
import { enterInNesting } from "@/core/editor/extensions/nesting";
import "@/features/editor/editor.css";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import { autoPairPluginKey } from "@/core/editor/extensions/auto-pair";
import { referenceDropDoor } from "@/core/editor/extensions/reference-drop";
import type { DropDoor } from "@/core/editor/landing/drop-plan";
import { sanitizePastedHTML } from "@/core/editor/sanitize-paste";
import { referenceDropOptions } from "@/features/project/context/entry-drag/reference-drop-options";
import { cn } from "@/lib/utils";
import { type OpenComposerReference, useComposerLinkRuntime } from "./useComposerLinkRuntime";
import { useLiveReferences } from "./useLiveReferences";

const EMPTY_COMPOSER_DOC = { type: "doc", content: [{ type: "paragraph" }] };

export function restoreComposerSelection(editor: Editor, selection: ComposerSelection): void {
  editor.view.dispatch(
    editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, selection.anchor, selection.head),
    ),
  );
}

export function composerReferenceNode(schema: Schema, row: ReferenceTerminalRow): PMNode {
  return schema.nodeFromJSON(composerReferenceContent(pickedRowReference(row)));
}

/** Unwraps document-only `<figure>` elements into a paragraph holding their `<img>` and caption. */
function transformComposerPastedHTML(html: string): string {
  if (!/<figure\b/i.test(html)) return html;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  for (const figure of Array.from(parsed.body.querySelectorAll("figure"))) {
    const img = figure.querySelector("img");
    const caption = (
      figure.getAttribute("data-caption") ??
      figure.querySelector("figcaption")?.textContent ??
      ""
    ).trim();
    const p = parsed.createElement("p");
    if (img) p.appendChild(img);
    if (caption) {
      if (img) p.appendChild(parsed.createTextNode(` ${caption}`));
      else p.appendChild(parsed.createTextNode(caption));
    }
    figure.replaceWith(p);
  }
  return parsed.body.innerHTML;
}

const composerReferenceKey = new PluginKey("composerReference");
const MARKDOWN_LINK_INPUT = /(?:^|[^\\])(!?)\[([^[\]\n\0]*)\]\(([^)\s\0]+)\)$/;

function composerReferenceNodeForHref(
  schema: Schema,
  input: {
    href: string;
    label: string;
    title: string | null;
    marks: readonly Mark[];
  },
  catalog: ReferenceBrowserCatalog | null,
): PMNode | null {
  const refType = schema.nodes.reference;
  if (!refType) return null;
  const resolved = input.href ? resolveDocumentHref(input.href, "/") : null;
  const row = resolved ? catalog?.resolveUri?.(resolved.uri) : null;
  if (row) {
    const target = row.action.reference;
    return refType.create(
      {
        href: storedHref({ kind: target.kind, uri: target.uri }, ""),
        ref: target.kind === "folder" ? `folder:${target.folderId}` : `doc:${target.documentId}`,
        title: input.title,
        label: input.label || target.label,
      },
      null,
      input.marks,
    );
  }
  return refType.create(
    {
      href: input.href,
      ref: null,
      title: input.title,
      label: input.label || input.href,
    },
    null,
    input.marks,
  );
}

function composerLinkNodeForHref(
  schema: Schema,
  input: {
    href: string;
    label: string;
    title: string | null;
    marks: readonly Mark[];
  },
  catalog: ReferenceBrowserCatalog | null,
): PMNode | null {
  const target = classifyLinkTarget(input.href);
  if (!target) return null;
  if (isInternalLinkTarget(target)) {
    return composerReferenceNodeForHref(schema, input, catalog);
  }
  const linkMark = schema.marks.link;
  if (!linkMark || !input.label) return null;
  return schema.text(input.label, [
    linkMark.create({ href: input.href, title: input.title, ref: null }),
    ...input.marks,
  ]);
}

function composerImageReferenceForSrc(
  schema: Schema,
  input: {
    src: string;
    alt: string;
    title: string | null;
    ref: unknown;
    marks: readonly Mark[];
  },
  catalog: ReferenceBrowserCatalog | null,
): PMNode | null {
  const refType = schema.nodes.reference;
  if (!refType) return null;
  const parsedRef = parseLinkRef(input.ref);
  const byRef =
    parsedRef?.kind === "doc"
      ? catalog?.resolveReference?.({ kind: "file", id: parsedRef.documentId })
      : null;
  const resolved = input.src ? resolveDocumentHref(input.src, "/") : null;
  const row = byRef ?? (resolved ? catalog?.resolveUri?.(resolved.uri) : null);
  if (row && row.action.reference.kind === "document") {
    const target = row.action.reference;
    return refType.create(
      {
        href: storedHref({ kind: "document", uri: target.uri }, ""),
        ref: `doc:${target.documentId}`,
        title: input.title,
        label: input.alt || target.label,
      },
      null,
      input.marks,
    );
  }
  if (parsedRef?.kind === "doc" && input.src) {
    return refType.create(
      {
        href: input.src,
        ref: `doc:${parsedRef.documentId}`,
        title: input.title,
        label: input.alt || input.src.split("/").filter(Boolean).at(-1) || "image",
      },
      null,
      input.marks,
    );
  }
  return null;
}

function composerImageNodeForSrc(
  schema: Schema,
  input: {
    src: string;
    alt: string;
    title: string | null;
    marks: readonly Mark[];
  },
  catalog: ReferenceBrowserCatalog | null,
): PMNode | null {
  if (!classifyLinkTarget(input.src)) return null;
  const refNode = composerImageReferenceForSrc(schema, { ...input, ref: null }, catalog);
  if (refNode) return refNode;
  const imageType = schema.nodes.image;
  if (!imageType) return null;
  return imageType.create({ src: input.src, alt: input.alt || null, title: input.title });
}

/**
 * Resolve address-only and ahead links through the catalog when content enters the
 * composer (paste, initial draft, edit, hand-back); keep unresolved internal links
 * as `reference` chips (`ref: null`) so the link resolver renders them with the same
 * missing styling as sent messages.
 */
function normalizeComposerFragment(
  fragment: Fragment,
  schema: Schema,
  catalog: ReferenceBrowserCatalog | null,
): { fragment: Fragment; changed: boolean } {
  let changed = false;
  const mapNode = (node: PMNode): PMNode | null => {
    if (node.type.name === "reference") {
      const parsedRef = parseLinkRef(node.attrs.ref);
      if (parsedRef?.kind === "doc" || parsedRef?.kind === "folder") return node;
      const href = String(node.attrs.href ?? "");
      const label = String(node.attrs.label ?? "");
      const title = typeof node.attrs.title === "string" ? node.attrs.title : null;
      const next = href
        ? composerReferenceNodeForHref(schema, { href, label, title, marks: node.marks }, catalog)
        : label
          ? schema.text(label, node.marks)
          : null;
      if (!next?.eq(node)) changed = true;
      return next;
    }
    if (node.type.name === "image") {
      const refNode = composerImageReferenceForSrc(
        schema,
        {
          src: String(node.attrs.src ?? ""),
          alt: typeof node.attrs.alt === "string" ? node.attrs.alt : "",
          title: typeof node.attrs.title === "string" ? node.attrs.title : null,
          ref: node.attrs.ref,
          marks: node.marks,
        },
        catalog,
      );
      if (refNode) {
        changed = true;
        return refNode;
      }
      return node;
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
  fragment.forEach((node) => {
    const mapped = mapNode(node);
    if (mapped) nodes.push(mapped);
  });
  return changed
    ? { fragment: Fragment.fromArray(nodes), changed: true }
    : { fragment, changed: false };
}

function normalizePastedComposerSlice(
  slice: Slice,
  schema: Schema,
  catalog: ReferenceBrowserCatalog | null,
): Slice {
  const { fragment, changed } = normalizeComposerFragment(slice.content, schema, catalog);
  return changed ? new Slice(fragment, slice.openStart, slice.openEnd) : slice;
}

export function normalizeComposerDoc(
  doc: PMNode,
  schema: Schema,
  catalog: ReferenceBrowserCatalog | null,
): PMNode {
  const { fragment, changed } = normalizeComposerFragment(doc.content, schema, catalog);
  return changed ? doc.copy(fragment) : doc;
}

type UseComposerEditorOptions = {
  initialDraft?: ComposerDraftSnapshot | null;
  referenceCatalog?: ReferenceBrowserCatalog | null;
  uploadProjectId?: string | null;
  uploadChatId?: string | null;
  onOpenReference?: OpenComposerReference;
  onDraftChange?: (change: ComposerDraftChange) => void;
  onDocChange?: () => void;
  ariaLabel: string;
  editorClassName: string;
  /** Passed directly to TipTap `autofocus`: `undefined` keeps restored selection, `false` disables autofocus. */
  autoFocus?: boolean | "start" | "end" | "all";
  editable?: boolean;
  extraExtensions?: readonly AnyExtension[];
  filesDoor?: DropDoor;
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
    uploadChatId = null,
    ariaLabel,
    editorClassName,
    autoFocus,
    editable = true,
    extraExtensions,
    filesDoor,
    skillDoor,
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
    const ComposerReferenceExtension = Extension.create({
      name: "composerReference",
      // Above AutoPairExtension (100) so closing `)` on `[label](href)` converts to a chip
      // instead of stepping over the auto-paired `)` and leaving raw markdown text.
      priority: 150,
      addProseMirrorPlugins() {
        return [
          new Plugin({
            key: composerReferenceKey,
            props: {
              handleTextInput(view, from, to, text) {
                if (text !== ")" || view.composing || from !== to) return false;
                const { state } = view;
                const $from = state.doc.resolve(from);
                if ($from.parent.type.spec.code) return false;
                const before = $from.parent.textBetween(0, $from.parentOffset, "\0", "\0");
                const match = MARKDOWN_LINK_INPUT.exec(`${before})`);
                if (!match) return false;
                const isImage = match[1] === "!";
                const label = match[2] ?? "";
                const rawHref = match[3] ?? "";
                if (!isImage && !label) return false;
                const offset = match[0].startsWith(isImage ? "!" : "[") ? 0 : 1;
                const linkStart = from - (match[0].length - offset - 1);
                const codeMark = state.schema.marks.code;
                if (codeMark && state.doc.rangeHasMark(linkStart, from, codeMark)) return false;
                const linkMark = state.schema.marks.link;
                const marks = state.doc
                  .resolve(linkStart)
                  .marks()
                  .filter((mark) => mark.type !== linkMark && mark.type !== codeMark);
                const node = isImage
                  ? composerImageNodeForSrc(
                      state.schema,
                      { src: rawHref, alt: label, title: null, marks },
                      referenceCatalogRef.current,
                    )
                  : composerLinkNodeForHref(
                      state.schema,
                      { href: rawHref, label, title: null, marks },
                      referenceCatalogRef.current,
                    );
                if (!node) return false;
                const autoClosed =
                  autoPairPluginKey
                    .getState(state)
                    ?.closers.some((entry) => entry.pos === to && entry.spec.close === ")") &&
                  to + 1 <= state.doc.content.size &&
                  state.doc.textBetween(to, to + 1) === ")";
                const replaceEnd = to + 1;
                // Commit the typed `)` inside the typing undo group, then convert in its own group
                // so Undo right after takes back only the conversion and restores the typed markdown.
                if (autoClosed) {
                  view.dispatch(
                    state.tr
                      .setSelection(TextSelection.create(state.doc, replaceEnd))
                      .setMeta(autoPairPluginKey, { consumed: to }),
                  );
                } else {
                  view.dispatch(state.tr.insertText(")", from, to));
                }
                const convertTr = closeHistory(
                  view.state.tr.replaceWith(linkStart, replaceEnd, node),
                );
                if (linkMark) convertTr.removeStoredMark(linkMark);
                view.dispatch(convertTr.scrollIntoView());
                view.dispatch(closeHistory(view.state.tr));
                return true;
              },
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
    return createComposerEditorExtensions({
      atReferences: {
        catalog: () => {
          const catalog = referenceCatalogRef.current;
          if (!catalog) return null;
          return {
            ...catalog,
            referenceNode: composerReferenceNode,
          };
        },
      },
      landing: {
        entries: entriesDoor,
        files: filesDoor,
        skill: skillDoor,
      },
      extraExtensions: [ComposerReferenceExtension, ...(extraExtensions ?? [])],
    });
  }, [entriesDoor, extraExtensions, filesDoor, skillDoor]);

  const editorProps = useMemo<EditorProps>(
    () => ({
      handleDOMEvents,
      clipboardTextSerializer: (copied, view) => {
        const schema = view.state.schema;
        let content = copied.content;
        if (content.firstChild?.type.spec.tableRole === "row") {
          if (content.childCount === 1 && content.firstChild.childCount === 1) {
            content = content.firstChild.firstChild?.content ?? Fragment.empty;
          } else {
            content = Fragment.from(schema.nodes.table.create(null, content));
          }
        }
        const blocks: PMNode[] = [];
        if (content.firstChild?.isInline) {
          blocks.push(schema.nodes.paragraph.create(null, content));
        } else {
          content.forEach((node) => {
            blocks.push(node);
          });
        }
        return serializeComposerText({
          type: "doc",
          content: blocks.map((node) => node.toJSON()),
        });
      },
      transformPastedHTML: (html) => transformComposerPastedHTML(sanitizePastedHTML(html)),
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
    chatId: uploadChatId,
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
    if (!editor || !initialDraft) return;
    const normalized = normalizeComposerDoc(
      editor.state.doc,
      editor.schema,
      referenceCatalogRef.current,
    );
    if (normalized !== editor.state.doc) {
      suppressDraftChangeRef.current = true;
      try {
        const tr = editor.state.tr
          .setMeta("addToHistory", false)
          .replaceWith(0, editor.state.doc.content.size, normalized.content);
        tr.setSelection(
          TextSelection.create(tr.doc, initialDraft.selection.anchor, initialDraft.selection.head),
        );
        editor.view.dispatch(tr);
      } finally {
        suppressDraftChangeRef.current = false;
      }
      return;
    }
    restoreComposerSelection(editor, initialDraft.selection);
  }, [editor, initialDraft]);

  useEffect(() => {
    const chrome = getEditorChrome(editor);
    if (!chrome) return;
    const send = () => {
      if (editor?.view.composing) return false;
      onSubmitRef.current();
      return true;
    };
    const newline = (state: EditorState, dispatch?: (tr: Transaction) => void) => {
      if (!editor || editor.view.composing) return false;
      if (enterInNesting(state, dispatch)) return true;
      return editor.commands.first(({ commands }) => [
        () => commands.newlineInCode(),
        () => commands.createParagraphNear(),
        () => commands.liftEmptyBlock(),
        () => commands.splitBlock(),
      ]);
    };
    return chrome.registerKeymap({
      id: "composer-submit",
      scope: "block",
      bindings: expanded
        ? { "Mod-Enter": send }
        : { Enter: send, "Mod-Enter": send, "Shift-Enter": newline },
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
          if (
            node.type.name === "hard_break" ||
            node.type.name === "table" ||
            node.type.name === "image"
          ) {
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
    dropDoors: { entries: entriesDoor, files: filesDoor, skill: skillDoor },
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
