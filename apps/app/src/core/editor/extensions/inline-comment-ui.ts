import type { Editor } from "@tiptap/core";

export type InlineCommentDisplay = "collapsed" | "expanded" | "hidden";

export type InlineCommentUiSnapshot = {
  display: InlineCommentDisplay;
  autoFocusPos: number | null;
  autoFocusNonce: number;
  collapsePos: number | null;
  collapseNonce: number;
};

class InlineCommentUiController {
  private snapshot: InlineCommentUiSnapshot = {
    display: "collapsed",
    autoFocusPos: null,
    autoFocusNonce: 0,
    collapsePos: null,
    collapseNonce: 0,
  };
  private listeners = new Set<() => void>();
  private revealHandler: (() => void) | null = null;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): InlineCommentUiSnapshot => this.snapshot;

  setDisplay(display: InlineCommentDisplay): void {
    if (this.snapshot.display === display) return;
    this.snapshot = { ...this.snapshot, display };
    this.emit();
  }

  requestAutoFocus(pos: number): void {
    this.snapshot = {
      ...this.snapshot,
      autoFocusPos: pos,
      autoFocusNonce: this.snapshot.autoFocusNonce + 1,
    };
    this.emit();
  }

  clearAutoFocus(pos: number): void {
    if (this.snapshot.autoFocusPos !== pos) return;
    this.snapshot = { ...this.snapshot, autoFocusPos: null };
    this.emit();
  }

  requestCollapse(pos: number): void {
    this.snapshot = {
      ...this.snapshot,
      collapsePos: pos,
      collapseNonce: this.snapshot.collapseNonce + 1,
    };
    this.emit();
  }

  clearCollapse(pos: number): void {
    if (this.snapshot.collapsePos !== pos) return;
    this.snapshot = { ...this.snapshot, collapsePos: null };
    this.emit();
  }

  setRevealHandler(handler: (() => void) | null): void {
    this.revealHandler = handler;
  }

  requestReveal(): void {
    this.revealHandler?.();
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

const controllers = new WeakMap<Editor, InlineCommentUiController>();

export function getInlineCommentUi(editor: Editor): InlineCommentUiController {
  let controller = controllers.get(editor);
  if (!controller) {
    controller = new InlineCommentUiController();
    controllers.set(editor, controller);
  }
  return controller;
}

export function setInlineCommentDisplay(editor: Editor, display: InlineCommentDisplay): void {
  getInlineCommentUi(editor).setDisplay(display);
}

export function setInlineCommentRevealHandler(editor: Editor, handler: (() => void) | null): void {
  getInlineCommentUi(editor).setRevealHandler(handler);
}

export function requestInlineCommentReveal(editor: Editor): void {
  getInlineCommentUi(editor).requestReveal();
}

export function requestInlineCommentAutoFocus(editor: Editor, pos: number): void {
  getInlineCommentUi(editor).requestAutoFocus(pos);
}

export function requestCommentBlockCollapse(editor: Editor, pos: number): void {
  getInlineCommentUi(editor).requestCollapse(pos);
}
