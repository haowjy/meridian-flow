/**
 * The editor's prose column — ONE geometry, owned here.
 *
 * Every editor surface (tracked and temp) shares a centered 48rem column when
 * no open comments are shown. The document toolbar row starts where the
 * centered prose starts, so nothing shifts when switching tabs or when a host
 * mounts the editor without it.
 *
 * The ProseMirror node spans the whole canvas, so every press, sweep and drag
 * in the pane is inside `view.dom`. Its own padding is the whole margin: the
 * centring (whatever the pane has beyond 56rem, halved) plus the inset below.
 * The text column sits where a centered 48rem wrapper with these insets put it:
 *
 *   pane (container)   leading (handle side)   trailing
 *   < @2xl (42rem)     48                       32
 *   @2xl – @3xl        56                       56
 *   >= @3xl (48rem)    64                       64
 *
 * When a document has open comments (`[data-comments-column]` on the scroll
 * pane), the comment column is part of this same geometry: the prose shifts
 * left to reserve `COMMENT_COLUMN_RESERVE` (304px = 32px gap + 256px card +
 * 16px pad) on the trailing side, and the combined `[prose + comment column]`
 * spread centers once the pane exceeds 60rem. On narrow panes where prose plus
 * the comment column cannot fit, the canvas holds `COMMENT_MIN_PROSE_WIDTH`
 * (448px / 28rem, ~56–60 chars/line) and the scroll pane scrolls horizontally
 * while the document toolbar stays put. On phones (< 528px), the prose floor
 * caps to `100cqi - 5rem` so lines still wrap inside the viewport while
 * swiping right reveals the comment column.
 *
 * Every step answers to the PANE (EditorSurfaceFrame's `@container`), not the
 * viewport: the side's document, a narrow window and the phone all get
 * the narrow tiers because their pane is narrow, whatever the screen.
 *
 * Both gutters are load-bearing, because chrome drawn past the text edge lives
 * in the manuscript's own scroll pane, which clips it:
 * - LEADING holds the block handle and the table's row grips, so it never drops
 *   below `MARGIN_GUTTER_MIN` (`surfaces/blocks/block-geometry.ts`, 48px).
 * - TRAILING holds less: a full-width table's Add column tab, which reaches
 *   `ADD_TAB_GAP + ADD_TAB` = 27px past the table (`surfaces/table/table-anchors.ts`),
 *   so 32px is its floor — and `COMMENT_COLUMN_GAP` keeps that same 32px floor.
 * A narrow pane gives the difference back to the line on the trailing side
 * (#744); wide panes stay symmetric around the centered 48rem column.
 *
 * Change any inset only by editing this file; never re-encode these classes
 * at a call site.
 */

import { cn } from "@/lib/utils";

export const COMMENT_COLUMN_WIDTH = 256;
export const COMMENT_COLUMN_GAP = 32;
export const COMMENT_COLUMN_RIGHT_PAD = 16;
export const COMMENT_MIN_PROSE_WIDTH = 448;

export const editorColumnChrome =
  "mx-auto w-full max-w-4xl px-4 @md:pr-8 @md:pl-12 @2xl:px-14 @3xl:px-16";

/**
 * Minimum canvas width when the comment column is active:
 * 3rem lead + min(28rem, max(0px, 100cqi - 5rem)) prose + 19rem comment column.
 */
export const editorCommentCanvasMinWidth =
  "min-w-[calc(3rem+min(28rem,max(0px,100cqi-5rem))+19rem)]";

/**
 * Fill chain for `EditorContent`, so the ProseMirror
 * node reaches the bottom of the scroll area — clicking below the last line
 * must land in the editor. Percentage `min-h-full` alone breaks here: a
 * min-height-driven parent is not a definite height, so the child's
 * percentage resolves to auto and the prose node collapses to its content.
 * Definite flex heights (`flex-1` down the chain) are what make it resolve.
 */
export const editorColumnFill = "flex min-h-full flex-1 flex-col";

export const editorProseScrollPastEnd = "pb-[50vh]";

/**
 * ProseMirror node classes (TipTap `editorProps.attributes.class`).
 * The top inset depends on the toolbar: the docked row already provides the
 * breathing room, so the prose trims its own reserve. Chosen at editor
 * creation — hosts don't toggle the toolbar after mount.
 *
 * `shrink-0` is load-bearing, not decoration. The prose node is the last link
 * in the fill chain above, so it is a flex item in a column, and `min-h-full`
 * replaces the automatic minimum size that would otherwise hold a flex item at
 * its content height. Without it the flex algorithm squashes the box back down
 * to the scroll viewport: the blocks overflow it and still scroll, but the
 * scroll-past-end reserve ends up drawn behind them instead of below the last
 * line, and the manuscript stops dead at its final block.
 */
export function editorProseClass(toolbar: "docked" | "none"): string {
  return cn(
    "prose-tokens document-prose min-h-full shrink-0",
    "[--prose-lead:3rem] [--prose-trail:2rem] @2xl:[--prose-lead:3.5rem] @2xl:[--prose-trail:3.5rem] @3xl:[--prose-lead:4rem] @3xl:[--prose-trail:4rem]",
    "pl-[calc(max(0px,(100%-56rem)/2)+var(--prose-lead))]",
    "pr-[max(calc(max(0px,(100%-56rem)/2)+var(--prose-trail)),calc(100%-max(0px,(100%-56rem)/2)-var(--prose-lead)-76ch+5rem))]",
    "[[data-comments-column]_&]:pl-[calc(max(0px,(100%-60rem)/2)+3rem)]",
    "[[data-comments-column]_&]:pr-[max(calc(max(0px,(100%-60rem)/2)+19rem),calc(100%-max(0px,(100%-60rem)/2)-3rem-76ch+5rem))]",
    editorProseScrollPastEnd,
    toolbar === "docked" ? "pt-5" : "pt-6 md:pt-8",
  );
}
