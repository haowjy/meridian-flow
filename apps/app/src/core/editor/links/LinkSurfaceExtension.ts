import { classifyLinkTarget, parseLinkRef } from "@meridian/contracts";
import { type Editor, Extension } from "@tiptap/core";
import type { Node as PMNode, Slice } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { uploads } from "@/core/uploads/upload-store";

import { anchorRange, type EditorAnchor, resolveAnchorIn } from "../anchors";
import { getEditorChrome, hoverOwner, pastSlop } from "../chrome";
import { linkClipboardPlugin } from "./link-clipboard";
import {
  anchorLinkRange,
  type LinkSelection,
  linkAt,
  linkAtElement,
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
  linkKeyOfAttrs,
} from "./link-resolution";
import {
  getLinkAnswerCache,
  getLinkSurface,
  LINK_SURFACE_NAME,
  type LinkSurfaceStorage,
} from "./link-storage";
import { createLinkSurface, type LinkMenuTarget, type LinkPoint } from "./link-surface";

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
  return followLinkFrom(editor, linkKeyOfAttrs(link.attributes)) !== "unavailable";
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
            const link = anchor ? linkAtElement(view, anchor) : linkAtSelection(editor);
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
              const link = linkAtElement(view, anchor);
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
           * A dragged reference pill or a selection covering one internal link is also the entry
           * the link names, handed to the app. ProseMirror's own `dragstart` ran first (its
           * listeners predate the plugin views), so a drop back into this editor moves the node as
           * it always did; the app's drag only decides what a drop elsewhere means.
           */
          const announceDrag = (event: DragEvent) => {
            if (!view.dragging || !surface.dragSource) return;
            const dragged = draggedLinkEntry(view, event);
            if (dragged) surface.dragSource({ ...dragged, event });
          };
          view.dom.addEventListener("dragstart", announceDrag);

          return {
            destroy() {
              view.dom.removeEventListener("dragstart", announceDrag);
              editor.off("transaction", followDocument);
              releaseHover?.();
              releaseHover = null;
              releaseKeymap?.();
              releaseClaim?.();
            },
          };
        },

        props: {
          handleDOMEvents: {
            mousedown(view, event) {
              const { from, to } = view.state.selection;
              press = {
                origin: { x: event.clientX, y: event.clientY },
                selection: anchorRange(view.state, { from, to }),
              };
              return event.button === 0 && !event.shiftKey && selectFromPill(view, event);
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

function singleReferenceInSlice(slice: Slice | undefined): PMNode | null {
  if (slice?.content.childCount !== 1) return null;
  const first = slice.content.firstChild;
  if (!first) return null;
  if (first.type.name === "reference") return first;
  if (first.isTextblock && first.childCount === 1 && first.firstChild?.type.name === "reference") {
    return first.firstChild;
  }
  return null;
}

function linkEntryOf(
  attrs: Record<string, unknown>,
  name: string,
): { entry: { kind: "file" | "folder"; id: string }; name: string } | null {
  const ref = parseLinkRef(linkKeyOfAttrs(attrs).ref);
  if (ref?.kind === "doc") return { entry: { kind: "file", id: ref.documentId }, name };
  if (ref?.kind === "folder") return { entry: { kind: "folder", id: ref.folderId }, name };
  return null;
}

function draggedLinkEntry(
  view: EditorView,
  event: DragEvent,
): { entry: { kind: "file" | "folder"; id: string }; name: string } | null {
  const dragged = singleReferenceInSlice(view.dragging?.slice);
  if (dragged) return linkEntryOf(dragged.attrs, String(dragged.attrs.label ?? ""));

  const { from, to, empty } = view.state.selection;
  if (empty) return null;
  const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
  if (at === undefined || at < from || at > to) return null;
  const link =
    (to === from + 1 ? linkAt(view.state, from) : null) ??
    linkAt(view.state, from + 1) ??
    linkAt(view.state, from);
  if (!link || link.from > from || link.to < to) return null;
  return linkEntryOf(link.attributes, linkText(view.state.doc, link.from, link.to).text);
}

function rawAnchorIn(view: EditorView, node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const anchor = node.closest("a");
  return anchor instanceof HTMLElement && view.dom.contains(anchor) ? anchor : null;
}

function isHiddenInternalAnchor(view: EditorView, anchor: HTMLElement): boolean {
  return (
    (anchor.hasAttribute("data-link-chip") || anchor.hasAttribute("data-meridian-link")) &&
    Boolean(view.dom.closest('[data-hide-internal-links="true"]'))
  );
}

function anchorIn(view: EditorView, node: EventTarget | null): HTMLElement | null {
  const anchor = rawAnchorIn(view, node);
  if (!anchor || isHiddenInternalAnchor(view, anchor)) return null;
  return anchor;
}

function menuTarget(state: EditorState, link: LinkSelection): LinkMenuTarget {
  const { ref, href } = linkKeyOfAttrs(link.attributes);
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
 * it is read from the node or mark at the anchor's position. The rendered href
 * stands in when the anchor no longer maps to a link.
 */
function linkKeyOf(view: EditorView, anchor: HTMLElement): LinkKey {
  const link = linkAtElement(view, anchor);
  if (link) return linkKeyOfAttrs(link.attributes);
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

function caretPoint(view: EditorView): LinkPoint {
  const coords = view.coordsAtPos(view.state.selection.from);
  return { x: coords.left, y: coords.bottom };
}

/**
 * A drag that starts on a pill selects text from the pill's nearer edge. The browser can't
 * start a selection inside the pill, which isn't editable text, and the caret it would place
 * is read back over this selection on mouse-up, so the press is taken from the browser and
 * ProseMirror and the sweep is followed here. A click still follows the link.
 */
function selectFromPill(view: EditorView, press: MouseEvent): boolean {
  const slot =
    press.target instanceof Element ? press.target.closest("[data-link-chip-slot]") : null;
  if (!slot || !view.dom.contains(slot)) return false;
  const pos = view.posAtDOM(slot, 0);
  if (view.state.doc.nodeAt(pos)?.type.name !== "reference") return false;
  press.preventDefault();
  if (!view.hasFocus()) view.focus();
  const box = slot.getBoundingClientRect();
  const anchor = press.clientX < box.left + box.width / 2 ? pos : pos + 1;

  const move = (event: MouseEvent) => {
    if (!pastSlop(event.clientX - press.clientX, event.clientY - press.clientY)) return;
    const head = view.posAtCoords({ left: event.clientX, top: event.clientY });
    if (!head) return;
    const { doc } = view.state;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.between(doc.resolve(anchor), doc.resolve(head.pos))),
    );
  };
  const end = () => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", end);
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", end);
  return true;
}
