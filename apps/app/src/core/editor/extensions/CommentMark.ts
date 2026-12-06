import { documentMarks } from "@meridian/prosemirror-schema";
import { Mark } from "@tiptap/core";
import { DOMSerializer, type MarkSpec } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { pastSlop } from "../chrome";
import {
  COMMENT_MARK_NAME,
  type CommentDisplayStore,
  type CommentMarkStorage,
  createCommentDisplayStore,
  innermostCommentAt,
} from "../comments";

const spec = documentMarks.comment as MarkSpec;
const commentMarkPluginKey = new PluginKey("meridianCommentMark");
const PAINTED_COMMENT_SELECTOR = 'span[data-comment-id][data-comment-state="open"]';

export const CommentMark = Mark.create({
  name: COMMENT_MARK_NAME,
  // Higher than TipTap Link's 1000 so comment spans render outside link marks.
  priority: 1100,
  inclusive: spec.inclusive,
  excludes: spec.excludes,

  addAttributes: () => ({
    id: {
      default: null,
      rendered: false,
      parseHTML: (element: HTMLElement) => element.dataset.commentId || null,
    },
  }),

  parseHTML: () => [{ tag: "span[data-comment-id]" }],

  renderHTML: ({ mark }) => [
    "span",
    { "data-comment-id": String(mark.attrs.id ?? ""), class: "meridian-comment" },
    0,
  ],

  addStorage(): CommentMarkStorage {
    // TipTap shallow-copies addStorage() with Object.assign, which flattens getters on the
    // returned object into static properties; wrapping preserves the live store reference.
    return { store: createCommentDisplayStore() };
  },

  onDestroy() {
    this.storage.store.destroy();
  },

  addMarkView() {
    const display = this.storage.store;
    return ({ mark }) => {
      const commentId = typeof mark.attrs.id === "string" && mark.attrs.id ? mark.attrs.id : "";
      const { dom, contentDOM } = DOMSerializer.renderSpec(document, [
        "span",
        { "data-comment-id": commentId, class: "meridian-comment" },
        0,
      ]);
      const element = dom as HTMLElement;
      const release = drawCommentMark(element, commentId, display);
      return {
        dom: element,
        contentDOM,
        ignoreMutation: (mutation) => mutation.type === "attributes" && mutation.target === element,
        destroy: release,
      };
    };
  },

  addProseMirrorPlugins() {
    const display = this.storage.store;
    let pressOrigin: { x: number; y: number } | null = null;

    return [
      new Plugin({
        key: commentMarkPluginKey,

        view(view) {
          const handleMouseOver = (event: MouseEvent) => {
            const span = paintedCommentIn(view, event.target);
            if (!span) {
              if (anchorIn(view, event.target)) display.setHoveredCommentId(null);
              return;
            }
            const pos = commentEventPos(view, event, span);
            display.setHoveredCommentId(innermostCommentAt(view.state.doc, pos, display.statuses));
          };

          const handleMouseOut = (event: MouseEvent) => {
            if (!paintedCommentIn(view, event.target)) return;
            if (paintedCommentIn(view, event.relatedTarget)) return;
            display.setHoveredCommentId(null);
          };

          view.dom.addEventListener("mouseover", handleMouseOver);
          view.dom.addEventListener("mouseout", handleMouseOut);
          return {
            destroy() {
              view.dom.removeEventListener("mouseover", handleMouseOver);
              view.dom.removeEventListener("mouseout", handleMouseOut);
            },
          };
        },

        props: {
          handleDOMEvents: {
            mousedown(_view, event) {
              pressOrigin = { x: event.clientX, y: event.clientY };
              return false;
            },

            click(view, event) {
              const origin = pressOrigin;
              pressOrigin = null;
              if (event.button !== 0) return false;
              const swept = origin
                ? pastSlop(event.clientX - origin.x, event.clientY - origin.y)
                : false;
              if (swept) return false;
              const span = paintedCommentIn(view, event.target);
              if (!span) return false;
              const pos = commentEventPos(view, event, span);
              const innermostId = innermostCommentAt(view.state.doc, pos, display.statuses);
              if (innermostId) display.notifyClick(innermostId, span);
              // Caret-first: never intercept or prevent default on a comment passage.
              return false;
            },
          },
        },
      }),
    ];
  },
});

function drawCommentMark(
  element: HTMLElement,
  commentId: string,
  display: CommentDisplayStore | null,
): () => void {
  if (!display || !commentId) return () => {};
  const sync = () => {
    const isOpen = display.statuses.get(commentId) === "open";
    const isActive = isOpen && display.activeCommentId === commentId;
    const isHovered = isOpen && display.hoveredCommentId === commentId;

    draw(element, "data-comment-state", isOpen ? "open" : null);
    draw(element, "data-comment-active", isActive ? "true" : null);
    draw(element, "data-comment-hovered", isHovered ? "true" : null);
  };
  sync();
  return display.subscribe(sync);
}

function draw(element: HTMLElement, name: string, value: string | null): void {
  if (element.getAttribute(name) === value) return;
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

function anchorIn(view: EditorView, target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const anchor = target.closest("a");
  return anchor instanceof HTMLElement && view.dom.contains(anchor) ? anchor : null;
}

function paintedCommentIn(view: EditorView, target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  // Clicking or hovering a link/chip inside a comment belongs to the link.
  if (anchorIn(view, target)) return null;
  const span = target.closest(PAINTED_COMMENT_SELECTOR);
  return span instanceof HTMLElement && view.dom.contains(span) ? span : null;
}

function commentEventPos(view: EditorView, event: MouseEvent, span: HTMLElement): number {
  return (
    view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.posAtDOM(span, 0)
  );
}
