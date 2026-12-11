import { parseLinkRef } from "@meridian/contracts";
import { type Editor, Extension } from "@tiptap/core";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { uploads } from "@/core/uploads/upload-store";

import { anchorRange, type EditorAnchor, resolveAnchorIn } from "../anchors";
import { getEditorChrome, hoverOwner, pastSlop } from "../chrome";
import { chipLinkTarget } from "./link-chip";
import { linkClipboardPlugin } from "./link-clipboard";
import {
  anchorLinkRange,
  type LinkSelection,
  linkAt,
  linkAtSelection,
  linkText,
  relocateLink,
} from "./link-commands";
import {
  followLink,
  type LinkFollowResult,
  linkClickIntent,
  MIDDLE_BUTTON,
} from "./link-navigation";
import { createLinkRequester } from "./link-requester";
import {
  createLinkAnswerCache,
  goneLinkDocumentId,
  type LinkKey,
  linkKeyOfMark,
} from "./link-resolution";
import {
  getLinkAnswerCache,
  getLinkSurface,
  LINK_SURFACE_NAME,
  type LinkSurfaceStorage,
} from "./link-storage";
import { createLinkSurface, type LinkMenuTarget, type LinkPoint } from "./link-surface";
import { classifyLinkTarget } from "./link-target";

const linkSurfacePluginKey = new PluginKey(LINK_SURFACE_NAME);

export function openLinkForm(editor: Editor | null): boolean {
  const surface = getLinkSurface(editor);
  if (!editor || !surface || !editor.isEditable) return false;
  surface.openForm(caretPoint(editor.view));
  return true;
}

export function followLinkFrom(
  editor: Editor,
  key: LinkKey,
  options?: { background?: boolean },
): LinkFollowResult {
  const pending = parseLinkRef(key.ref);
  if (pending?.kind === "doc") {
    const upload = uploads.of(pending.documentId);
    if (upload?.kind === "failed" && upload.retryable) {
      uploads.retry(pending.documentId);
      return "navigated";
    }
    if (upload) return "unavailable";
  }
  const surface = getLinkSurface(editor);
  const answer = getLinkAnswerCache(editor)?.read(key) ?? null;
  if (!surface || (answer?.state === "gone" && !goneLinkDocumentId(answer, key)))
    return "unavailable";
  return followLink(
    { target: classifyLinkTarget(key.href), ref: key.ref, background: options?.background },
    surface.navigator,
  );
}

function followLinkAtSelection(editor: Editor | null): boolean {
  const link = editor && linkAtSelection(editor);
  if (!editor || !link) return false;
  return followLinkFrom(editor, linkKeyOfMark(link.attributes)) !== "unavailable";
}

export const LinkSurfaceExtension = Extension.create({
  name: LINK_SURFACE_NAME,

  addStorage(): LinkSurfaceStorage {
    const resolution = createLinkAnswerCache();
    return {
      surface: createLinkSurface(),
      resolution,
      requester: createLinkRequester(resolution),
    };
  },

  onDestroy() {
    this.storage.surface.destroy();
    this.storage.resolution.destroy();
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const { surface, resolution } = this.storage;

    const isChipLink = (attrs: { readonly [attribute: string]: unknown }): boolean =>
      chipLinkTarget(attrs.href) !== null;

    // What the current press started from: where the pointer was, and where
    // the writer's selection was before ProseMirror moved it. The selection is
    // an anchor rather than two numbers — a press and its click are two events,
    // and a peer's write can land between them.
    let press: { origin: LinkPoint; selection: EditorAnchor } | null = null;
    let releaseHover: (() => void) | null = null;

    const handleLinkPress = (view: EditorView, event: MouseEvent, button: number): boolean => {
      const rawAnchor = rawAnchorIn(view, event.target);
      if (rawAnchor && isHiddenInternalAnchor(view, rawAnchor)) {
        event.preventDefault();
        return false;
      }
      const anchor = rawAnchor;
      if (!anchor) return false;

      const started = press;
      press = null;
      const swept = started?.origin
        ? pastSlop(event.clientX - started.origin.x, event.clientY - started.origin.y)
        : false;

      event.preventDefault();

      const intent = linkClickIntent({
        button,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        swept,
      });
      if (intent.action === "place-caret") return false;

      const followed = followLinkFrom(editor, linkKeyOf(view, anchor), {
        background: intent.background,
      });
      if (followed === "unavailable") return button === MIDDLE_BUTTON;

      restoreSelection(view, started?.selection);
      return true;
    };

    return [
      linkClipboardPlugin(editor.schema, resolution),

      new Plugin({
        key: linkSurfacePluginKey,

        /**
         * Registration rides the view's lifetime rather than TipTap's `create`
         * event, which is emitted a macrotask late — long enough for the first
         * Ctrl+K to miss it.
         */
        view(view) {
          const chrome = getEditorChrome(editor);

          releaseHover =
            chrome?.registerHoverAnchor<HTMLElement>({
              id: "link-hint",
              probe: ({ element }) => {
                const anchor = anchorIn(view, element);
                if (!anchor) return null;
                const owner = hoverOwner(view, anchor);
                return owner ? { owner, value: anchor } : null;
              },
              onSettle: (element) => {
                const key = element && linkKeyOf(view, element);
                const target = key && classifyLinkTarget(key.href);
                surface.showHint(
                  target && element && key ? { element, target, ref: key.ref } : null,
                );
              },
            }) ?? null;

          const openKeyboardMenu = () => {
            const anchor = anchorIn(view, document.activeElement);
            const link = anchor
              ? linkAt(view.state, view.posAtDOM(anchor, 0) + 1)
              : linkAtSelection(editor);
            if (!link) return false;
            const rect = anchor?.getBoundingClientRect();
            surface.openMenu({
              at: rect ? { x: rect.left, y: rect.bottom } : caretPoint(view),
              ...menuTarget(view.state, link),
            });
            return true;
          };
          const releaseKeymap = chrome?.registerKeymap({
            id: "link-surface",
            scope: "document",
            bindings: {
              "Mod-k": () => openLinkForm(editor),
              "Alt-Enter": () => followLinkAtSelection(editor),
              Enter: () => {
                const anchor = anchorIn(view, document.activeElement);
                if (!anchor) return false;
                return followLinkFrom(editor, linkKeyOf(view, anchor)) !== "unavailable";
              },
              ContextMenu: openKeyboardMenu,
              "Shift-F10": openKeyboardMenu,
            },
          });

          const releaseClaim = chrome?.registerContextClaim({
            id: "link",
            claim: ({ element, event }) => {
              const anchor = anchorIn(view, element);
              if (!anchor) return false;
              // One character INTO the anchor: a link mark always covers at
              // least one character, and the position at its front edge is
              // ambiguous between the link and the text before it.
              const link = linkAt(view.state, view.posAtDOM(anchor, 0) + 1);
              if (!link) return false;

              surface.openMenu({
                at: { x: event.clientX, y: event.clientY },
                ...menuTarget(view.state, link),
              });
              return true;
            },
          });

          const followDocument = ({ transaction }: { transaction: Transaction }) => {
            const menu = surface.state.menu;
            if (!transaction.docChanged || !menu) return;
            const current = relocateLink(view.state, menu, transaction.mapping);
            surface.retargetMenu(current && menuTarget(view.state, current));
          };
          editor.on("transaction", followDocument);

          /**
           * A selection that is one internal link's text is also the entry the link names, handed
           * to the app. ProseMirror's own `dragstart` ran first (its listeners predate the plugin
           * views) and made the selection an ordinary text drag, so a drop back into this editor
           * moves the text as it always did; the app's drag only decides what a drop elsewhere
           * means. This listener sees the drag ProseMirror started (`view.dragging`), never starts
           * one: an unselected press still sweeps a selection (law 7), a selection that is more than
           * the link, an image or a block is ProseMirror's alone, and with no app registered the
           * text just drags as text.
           */
          const announceDrag = (event: DragEvent) => {
            if (!view.dragging || !surface.dragSource) return;
            const dragged = selectedLinkEntry(view, event);
            if (dragged) surface.dragSource({ ...dragged, event });
          };
          view.dom.addEventListener("dragstart", announceDrag);

          const onSelectionChange = () => nudgeCaretOutsideChip(view);
          view.dom.ownerDocument.addEventListener("selectionchange", onSelectionChange);

          return {
            update(currentView) {
              nudgeCaretOutsideChip(currentView);
            },
            destroy() {
              view.dom.ownerDocument.removeEventListener("selectionchange", onSelectionChange);
              view.dom.removeEventListener("dragstart", announceDrag);
              editor.off("transaction", followDocument);
              releaseHover?.();
              releaseHover = null;
              releaseKeymap?.();
              releaseClaim?.();
            },
          };
        },

        appendTransaction(transactions, oldState, newState) {
          const { selection } = newState;
          if (!(selection instanceof TextSelection)) return null;

          const linkType = newState.schema.marks.link;
          if (!linkType) return null;

          const isPointer = transactions.some((tr) => tr.getMeta("pointer"));
          let prevHead = oldState.selection.head;
          for (const tr of transactions) prevHead = tr.mapping.map(prevHead);

          if (selection.empty) {
            const pos = selection.from;
            const inside = internalLinkContaining(newState, pos, isChipLink);
            if (!inside) {
              if (
                newState.storedMarks?.some(
                  (mark) => mark.type === linkType && isChipLink(mark.attrs),
                )
              ) {
                return newState.tr.removeStoredMark(linkType);
              }
              return null;
            }
            const target = snapOutOfLink(pos, prevHead, inside, isPointer);
            return newState.tr
              .setSelection(TextSelection.create(newState.doc, target))
              .removeStoredMark(linkType);
          }

          const anchorInside = internalLinkContaining(newState, selection.anchor, isChipLink);
          const headInside = internalLinkContaining(newState, selection.head, isChipLink);
          if (!anchorInside && !headInside) return null;
          const nextAnchor = anchorInside
            ? selection.anchor <= selection.head
              ? anchorInside.from
              : anchorInside.to
            : selection.anchor;
          const nextHead = headInside
            ? isPointer
              ? selection.head >= selection.anchor
                ? headInside.to
                : headInside.from
              : snapOutOfLink(selection.head, prevHead, headInside, false)
            : selection.head;
          if (nextAnchor === selection.anchor && nextHead === selection.head) return null;
          return newState.tr.setSelection(TextSelection.create(newState.doc, nextAnchor, nextHead));
        },

        props: {
          decorations(state) {
            const { from, to, empty } = state.selection;
            if (empty) return null;
            const linkType = state.schema.marks.link;
            if (!linkType) return null;
            const decorations: Decoration[] = [];
            state.doc.nodesBetween(from, to, (node, pos) => {
              if (!node.isText) return;
              const mark = node.marks.find(
                (candidate) => candidate.type === linkType && isChipLink(candidate.attrs),
              );
              if (!mark) return;
              const start = Math.max(from, pos);
              const end = Math.min(to, pos + node.nodeSize);
              if (end > start)
                decorations.push(Decoration.inline(start, end, { "data-selected": "" }));
            });
            return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null;
          },

          handleKeyDown(view, event) {
            if (event.key !== "Backspace" && event.key !== "Delete") return false;
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
            const { selection } = view.state;
            if (!selection.empty || !view.editable) return false;
            const pos = selection.from;
            const adjacent =
              event.key === "Backspace"
                ? internalLinkAt(view.state, pos - 1, isChipLink)
                : internalLinkAt(view.state, pos + 1, isChipLink);
            if (!adjacent) return false;
            if (event.key === "Backspace" && adjacent.to !== pos) return false;
            if (event.key === "Delete" && adjacent.from !== pos) return false;
            view.dispatch(view.state.tr.delete(adjacent.from, adjacent.to));
            return true;
          },

          handleDOMEvents: {
            mousedown(view, event) {
              const { from, to } = view.state.selection;
              press = {
                origin: { x: event.clientX, y: event.clientY },
                selection: anchorRange(view.state, { from, to }),
              };
              return false;
            },

            click(view, event) {
              return handleLinkPress(view, event, event.button);
            },

            /**
             * The middle button navigates through `auxclick`, which `click`
             * never sees. Left alone it is the one path where a raw href in
             * the manuscript reaches the browser's own URL resolution — and an
             * internal spelling resolved that way lands on a page that has
             * nothing to do with the manuscript.
             */
            auxclick(view, event) {
              // Non-primary covers the right button too in some browsers, and
              // that one belongs to the claim ladder.
              if (event.button !== MIDDLE_BUTTON) return false;
              return handleLinkPress(view, event, event.button);
            },
          },
        },
      }),
    ];
  },
});

function selectedLinkEntry(
  view: EditorView,
  event: DragEvent,
): { entry: { kind: "file" | "folder"; id: string }; name: string } | null {
  const { from, to, empty } = view.state.selection;
  if (empty) return null;
  const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
  if (at === undefined || at < from || at > to) return null;
  const link = linkAt(view.state, from + 1) ?? linkAt(view.state, from);
  if (!link || link.from > from || link.to < to) return null;
  const ref = parseLinkRef(linkKeyOfMark(link.attributes).ref);
  const name = linkText(view.state.doc, link.from, link.to).text;
  if (ref?.kind === "doc") return { entry: { kind: "file", id: ref.documentId }, name };
  if (ref?.kind === "folder") return { entry: { kind: "folder", id: ref.folderId }, name };
  return null;
}

function rawAnchorIn(view: EditorView, node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const anchor = node.closest("a");
  return anchor instanceof HTMLElement && view.dom.contains(anchor) ? anchor : null;
}

function isHiddenInternalAnchor(view: EditorView, anchor: HTMLElement): boolean {
  return (
    anchor.hasAttribute("data-link-chip") &&
    Boolean(view.dom.closest('[data-hide-internal-links="true"]'))
  );
}

function anchorIn(view: EditorView, node: EventTarget | null): HTMLElement | null {
  const anchor = rawAnchorIn(view, node);
  if (!anchor || isHiddenInternalAnchor(view, anchor)) return null;
  return anchor;
}

function menuTarget(state: EditorState, link: LinkSelection): LinkMenuTarget {
  const { ref, href } = linkKeyOfMark(link.attributes);
  return {
    anchor: anchorLinkRange(state, { from: link.from, to: link.to }),
    href,
    ref,
    target: classifyLinkTarget(href),
    identity: link.identity,
  };
}

/**
 * The stored link under a rendered anchor. The ref never reaches the DOM, so
 * it is read from the mark at the anchor's own start: one character in, a
 * one-character link reads the link after it. The rendered href stands in
 * when the anchor no longer maps to a link.
 */
function linkKeyOf(view: EditorView, anchor: HTMLElement): LinkKey {
  const link = linkAt(view.state, view.posAtDOM(anchor, 0));
  if (link) return linkKeyOfMark(link.attributes);
  return {
    ref: null,
    href: anchor.getAttribute("data-meridian-link") ?? anchor.getAttribute("href") ?? "",
  };
}

/**
 * Put the selection back where the press found it.
 *
 * ProseMirror places the caret on `mousedown`, long before the gesture is
 * known to be a follow, and preventing that would take drag-selection from a
 * link with it. So the caret moves and comes back, and what the writer keeps
 * is the end state: the place they return to from the new tab.
 *
 * Where the press found it is resolved from the held anchor rather than from the
 * numbers it had then. A peer who types one line up between the press and the
 * click moves every position in the document, and clamping stale numbers to the
 * document's size puts the caret in the middle of somebody else's sentence.
 */
function restoreSelection(view: EditorView, selection: EditorAnchor | undefined): void {
  const at = selection && resolveAnchorIn(view.state, selection);
  if (!at) return;
  const { doc, selection: current } = view.state;
  if (current.from === at.from && current.to === at.to) return;

  const size = doc.content.size;
  const $from = doc.resolve(Math.min(at.from, size));
  const $to = doc.resolve(Math.min(at.to, size));
  // `between` lands on the nearest valid text position rather than throwing,
  // which matters when a peer reshaped the block during the press.
  view.dispatch(view.state.tr.setSelection(TextSelection.between($from, $to)));
}

function nudgeCaretOutsideChip(view: EditorView): void {
  if (!view.hasFocus() || !view.state.selection.empty) return;
  const domSel = view.dom.ownerDocument.getSelection();
  if (!domSel || !domSel.isCollapsed || !domSel.anchorNode) return;
  if (!view.dom.contains(domSel.anchorNode)) return;

  const anchorEl =
    domSel.anchorNode.nodeType === Node.ELEMENT_NODE
      ? (domSel.anchorNode as Element)
      : domSel.anchorNode.parentElement;
  const chip = anchorEl?.closest("a[data-link-chip]");
  if (!chip || !anchorIn(view, chip)) return;

  const parent = chip.parentNode;
  if (!parent) return;

  const atEnd =
    (domSel.anchorNode === chip && domSel.anchorOffset === chip.childNodes.length) ||
    (domSel.anchorNode.nodeType === Node.TEXT_NODE &&
      domSel.anchorOffset === (domSel.anchorNode.nodeValue?.length ?? 0) &&
      isLastTextIn(domSel.anchorNode, chip));
  if (atEnd) {
    if (chip.nextSibling?.nodeType === Node.TEXT_NODE) {
      domSel.collapse(chip.nextSibling, 0);
    } else {
      const idx = Array.prototype.indexOf.call(parent.childNodes, chip);
      if (idx >= 0) domSel.collapse(parent, idx + 1);
    }
    return;
  }

  const atStart =
    (domSel.anchorNode === chip && domSel.anchorOffset === 0) ||
    (domSel.anchorNode.nodeType === Node.TEXT_NODE &&
      domSel.anchorOffset === 0 &&
      isFirstTextIn(domSel.anchorNode, chip));
  if (atStart) {
    if (chip.previousSibling?.nodeType === Node.TEXT_NODE) {
      domSel.collapse(chip.previousSibling, chip.previousSibling.nodeValue?.length ?? 0);
    } else {
      const idx = Array.prototype.indexOf.call(parent.childNodes, chip);
      if (idx >= 0) domSel.collapse(parent, idx);
    }
  }
}

function isFirstTextIn(node: Node, container: Node): boolean {
  let current: Node | null = node;
  while (current && current !== container) {
    if (current.previousSibling) return false;
    current = current.parentNode;
  }
  return current === container;
}

function isLastTextIn(node: Node, container: Node): boolean {
  let current: Node | null = node;
  while (current && current !== container) {
    if (current.nextSibling) return false;
    current = current.parentNode;
  }
  return current === container;
}

function snapOutOfLink(
  pos: number,
  prevPos: number,
  link: LinkSelection,
  isPointer: boolean,
): number {
  const nearest = pos - link.from < link.to - pos ? link.from : link.to;
  if (isPointer) return nearest;
  if (prevPos <= link.from) return link.to;
  if (prevPos >= link.to) return link.from;
  return nearest;
}

function internalLinkAt(
  state: EditorState,
  pos: number,
  isChip: (attrs: { readonly [attribute: string]: unknown }) => boolean,
): LinkSelection | null {
  const link = linkAt(state, pos);
  return link && isChip(link.attributes) ? link : null;
}

function internalLinkContaining(
  state: EditorState,
  pos: number,
  isChip: (attrs: { readonly [attribute: string]: unknown }) => boolean,
): LinkSelection | null {
  const link = internalLinkAt(state, pos, isChip);
  return link && link.from < pos && pos < link.to ? link : null;
}

function caretPoint(view: EditorView): LinkPoint {
  const coords = view.coordsAtPos(view.state.selection.from);
  return { x: coords.left, y: coords.bottom };
}
