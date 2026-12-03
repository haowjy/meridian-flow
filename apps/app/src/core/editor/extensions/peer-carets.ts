import { t } from "@lingui/core/macro";
import type { RoomDocs } from "@meridian/document-model";
import { decodePoint, encodePoint, resolveCursor } from "@meridian/loro-prosemirror";
import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { getEditorChrome, hoverOwner, watchManuscriptLayout } from "../chrome";
import { AGENT_CURSOR_COLOR } from "../collaboration-colors";
import type { LocalPresenceFields } from "../local-presence";
import { pointAt } from "../loro-points";
import { FLASH_MS } from "./agent-edit-flash";

const REACH = 4;

export type PeerUser = {
  accountId?: string;
  name?: string | null;
  color?: string;
  agent?: boolean;
};

const colorOf = (user: PeerUser) => (user.agent ? AGENT_CURSOR_COLOR : String(user.color ?? ""));

const key = new PluginKey<DecorationSet>("peerCarets");
const REDRAW = "peerCaretsRedraw";

function wireCursor(docs: RoomDocs, state: EditorState) {
  const anchor = pointAt(docs, state.doc, state.selection.anchor);
  const head = pointAt(docs, state.doc, state.selection.head);
  return anchor && head ? { anchor: encodePoint(anchor), head: encodePoint(head) } : null;
}

type PeerCaret = {
  client: string;
  cursorKey: string;
  head: number;
  from: number;
  to: number;
  user: PeerUser;
};

function peerCarets(docs: RoomDocs, presence: LocalPresenceFields, doc: Node): PeerCaret[] {
  if (docs.isFreed) return [];
  const out: PeerCaret[] = [];
  for (const [client, state] of presence.peers.others()) {
    const cursor = state.cursor as { anchor?: unknown; head?: unknown } | null | undefined;
    const headPoint = decodePoint(cursor?.head);
    const anchorPoint = decodePoint(cursor?.anchor);
    const head = headPoint && resolveCursor(docs, doc, headPoint);
    const anchor = (anchorPoint && resolveCursor(docs, doc, anchorPoint)) ?? head;
    if (head == null || anchor == null) continue;
    out.push({
      client,
      cursorKey: JSON.stringify(cursor?.head ?? null),
      head,
      from: Math.min(anchor, head),
      to: Math.max(anchor, head),
      user: (state.user as PeerUser | undefined) ?? {},
    });
  }
  return out;
}

function pannedAway(view: EditorView, pos: number, x: number): boolean {
  const at = view.domAtPos(pos).node;
  for (
    let element = at instanceof Element ? at : at.parentElement;
    element && element !== view.dom;
    element = element.parentElement
  ) {
    if (element.scrollWidth <= element.clientWidth) continue;
    if (getComputedStyle(element).overflowX === "visible") continue;
    const box = element.getBoundingClientRect();
    if (x < box.left || x > box.right) return true;
  }
  return false;
}

function selectionKey(heads: readonly PeerCaret[]): string {
  return heads
    .filter((caret) => caret.from < caret.to)
    .map((caret) => `${caret.from}:${caret.to}:${colorOf(caret.user)}`)
    .sort()
    .join("|");
}

function currentSelectionKey(set: DecorationSet | undefined): string {
  if (!set) return "";
  return set
    .find()
    .map((deco) => `${deco.from}:${deco.to}:${deco.spec.color ?? ""}`)
    .sort()
    .join("|");
}

export type PeerCaretsOptions = {
  docs: RoomDocs | null;
  presence: LocalPresenceFields | null;
  user: PeerUser;
};

export const PeerCarets = Extension.create<PeerCaretsOptions>({
  name: "peerCarets",
  addOptions: () => ({ docs: null, presence: null, user: {} }),
  addProseMirrorPlugins() {
    const { editor } = this;
    const { docs, presence, user } = this.options;
    if (!docs || !presence) return [];
    const self = user.accountId;
    presence.setField("user", user);

    const decorate = (doc: Node, heads: readonly PeerCaret[] = peerCarets(docs, presence, doc)) =>
      DecorationSet.create(
        doc,
        heads
          .filter((caret) => caret.from < caret.to)
          .map((caret) => {
            const color = colorOf(caret.user);
            return Decoration.inline(
              caret.from,
              caret.to,
              {
                nodeName: "span",
                class: "meridian-collab-selection",
                style: `--caret-color: ${color}`,
              },
              { color },
            );
          }),
      );

    let currentView: EditorView | null = null;
    let pendingRedraw = false;

    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_config, state) => decorate(state.doc),
          apply: (tr, value, _old, state) => {
            if (tr.docChanged) {
              if (currentView?.composing) {
                pendingRedraw = true;
                return value.map(tr.mapping, tr.doc);
              }
              return decorate(state.doc);
            }
            const redraw = tr.getMeta(REDRAW) as PeerCaret[] | undefined;
            return redraw ? decorate(state.doc, redraw) : value;
          },
        },
        props: { decorations: (state) => key.getState(state) ?? null },
        view(view) {
          currentView = view;
          // An inline caret widget can split the browser's selection anchor.
          const layer = document.createElement("div");
          layer.className = "meridian-peer-carets";
          layer.setAttribute("aria-hidden", "true");
          view.dom.after(layer);
          const carets = new Map<
            string,
            {
              element: HTMLElement;
              cursorKey: string;
              head: number;
              flashTimer: ReturnType<typeof setTimeout> | null;
            }
          >();
          let initialized = false;
          const flashAgentLabel = (caret: {
            element: HTMLElement;
            flashTimer: ReturnType<typeof setTimeout> | null;
          }) => {
            if (caret.flashTimer !== null) clearTimeout(caret.flashTimer);
            caret.element.setAttribute("data-flash", "");
            caret.flashTimer = setTimeout(() => {
              caret.flashTimer = null;
              caret.element.removeAttribute("data-flash");
            }, FLASH_MS);
          };
          const clearCaretFlash = (caret: {
            element: HTMLElement;
            flashTimer: ReturnType<typeof setTimeout> | null;
          }) => {
            if (caret.flashTimer !== null) {
              clearTimeout(caret.flashTimer);
              caret.flashTimer = null;
            }
            caret.element.removeAttribute("data-flash");
          };
          let published = "";

          const publish = () => {
            if (editor.isDestroyed || docs.isFreed) return;
            const cursor = view.hasFocus() ? wireCursor(docs, view.state) : null;
            const next = JSON.stringify(cursor);
            if (next === published) return;
            published = next;
            presence.setField("cursor", cursor);
          };

          const draw = (heads = peerCarets(docs, presence, view.state.doc)) => {
            if (editor.isDestroyed) return;
            for (const [client, caret] of carets) {
              if (heads.some((head) => head.client === client)) continue;
              clearCaretFlash(caret);
              caret.element.remove();
              carets.delete(client);
            }
            if (heads.length === 0) return;
            // The editor content remounts view.dom (React's development double mount among
            // others); the layer follows it.
            if (layer.previousSibling !== view.dom) view.dom.after(layer);
            const base = layer.getBoundingClientRect();
            for (const peer of heads) {
              let caret = carets.get(peer.client);
              const isNew = !caret;
              const moved = caret !== undefined && caret.cursorKey !== peer.cursorKey;
              if (!caret) {
                const element = document.createElement("span");
                element.className = "meridian-collab-cursor";
                const label = document.createElement("span");
                label.className = "meridian-collab-cursor__label";
                element.append(label);
                layer.append(element);
                caret = { element, cursorKey: peer.cursorKey, head: peer.head, flashTimer: null };
                carets.set(peer.client, caret);
              }
              caret.cursorKey = peer.cursorKey;
              caret.head = peer.head;
              const at = view.coordsAtPos(peer.head);
              const { element } = caret;
              element.hidden = pannedAway(view, peer.head, at.left);
              element.toggleAttribute("data-agent", peer.user.agent === true);
              if (peer.user.agent === true) {
                if ((isNew && initialized) || moved) flashAgentLabel(caret);
              } else {
                clearCaretFlash(caret);
              }
              element.style.setProperty("--caret-color", colorOf(peer.user));
              element.style.left = `${at.left - base.left}px`;
              element.style.top = `${at.top - base.top}px`;
              element.style.height = `${at.bottom - at.top}px`;
              (element.firstElementChild as HTMLElement).textContent = peer.user.agent
                ? peer.user.name || t`AI`
                : self && peer.user.accountId === self
                  ? t`You`
                  : peer.user.name || t`Someone`;
            }
          };

          // Coalesced and out of the current dispatch: our own field write notifies too.
          let scheduled = false;
          let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
          const clearReconcile = () => {
            if (reconcileTimer !== null) {
              clearTimeout(reconcileTimer);
              reconcileTimer = null;
            }
          };
          const scheduleAfterComposition = () => {
            if (reconcileTimer !== null) return;
            reconcileTimer = setTimeout(() => {
              reconcileTimer = null;
              if (editor.isDestroyed || !pendingRedraw) return;
              if (view.composing) {
                scheduleAfterComposition();
                return;
              }
              onPeers();
            }, 60);
          };
          const onPeers = () => {
            if (scheduled) return;
            scheduled = true;
            queueMicrotask(() => {
              scheduled = false;
              if (editor.isDestroyed) return;
              const heads = peerCarets(docs, presence, view.state.doc);
              if (selectionKey(heads) !== currentSelectionKey(key.getState(view.state))) {
                if (view.composing) {
                  pendingRedraw = true;
                  scheduleAfterComposition();
                  draw(heads);
                } else {
                  pendingRedraw = false;
                  clearReconcile();
                  view.dispatch(
                    view.state.tr.setMeta(REDRAW, heads).setMeta("addToHistory", false),
                  );
                }
              } else {
                pendingRedraw = false;
                clearReconcile();
                draw(heads);
              }
            });
          };
          const stopPeers = presence.peers.subscribe(onPeers);
          const onBlur = () => publish();
          const onCompositionEnd = () => {
            if (pendingRedraw) scheduleAfterComposition();
          };
          view.dom.addEventListener("blur", onBlur);
          view.dom.addEventListener("focus", onBlur);
          view.dom.addEventListener("compositionend", onCompositionEnd);

          const stopWatching = watchManuscriptLayout(editor, [], () => draw());
          const release = getEditorChrome(editor)?.registerHoverAnchor<HTMLElement>({
            id: "peer-caret",
            probe: ({ x, y }) => {
              for (const { element, head } of carets.values()) {
                if (element.hidden) continue;
                const box = element.getBoundingClientRect();
                if (x < box.left - REACH || x > box.right + REACH) continue;
                if (y < box.top - REACH || y > box.bottom) continue;
                const at = view.domAtPos(head).node;
                const owner = hoverOwner(view, at instanceof Element ? at : at.parentElement);
                return owner ? { owner, value: element } : null;
              }
              return null;
            },
            onSettle: (hovered) => {
              for (const { element } of carets.values())
                element.toggleAttribute("data-hovered", element === hovered);
            },
          });

          draw();
          initialized = true;
          return {
            update: () => {
              publish();
              draw();
              initialized = true;
              if (pendingRedraw) {
                if (view.composing) scheduleAfterComposition();
                else {
                  clearReconcile();
                  onPeers();
                }
              }
            },
            destroy: () => {
              currentView = null;
              clearReconcile();
              for (const caret of carets.values()) clearCaretFlash(caret);
              stopPeers();
              view.dom.removeEventListener("blur", onBlur);
              view.dom.removeEventListener("focus", onBlur);
              view.dom.removeEventListener("compositionend", onCompositionEnd);
              if (published !== "" && published !== "null") presence.setField("cursor", null);
              release?.();
              stopWatching();
              layer.remove();
            },
          };
        },
      }),
    ];
  },
});
