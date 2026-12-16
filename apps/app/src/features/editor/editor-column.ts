/**
 * The editor's prose column — ONE geometry, owned here.
 *
 * Every editor surface (tracked and temp) shares a centered 43.75rem (700px)
 * prose column when no comment margin is active. The document toolbar row spans
 * the full pane width (every tab in a pane has the same width, so nothing shifts
 * between tabs); notices align to the prose column via `editorColumnChrome`,
 * while document properties (`lead`) and chapter comments inside the scroll
 * container share `editorProseHorizontalInset` with `.ProseMirror`.
 *
 * The ProseMirror node spans the whole canvas, so every press, sweep and drag
 * in the pane is inside `view.dom`. Its own padding is the whole margin: the
 * centring (whatever the pane has beyond 51.75rem, halved) plus the inset below.
 * The text column sits where a centered 43.75rem wrapper with these insets put it:
 *
 *   pane (container)   leading (handle side)   trailing
 *   < @2xl (42rem)     48                       32
 *   @2xl – @3xl        56                       56
 *   >= @3xl (48rem)    64                       64
 *
 * When the right margin is open (Comments or References), the scroll pane
 * carries `data-comments-margin="open"`. When closed/folded, the attribute is
 * omitted and prose returns to pure centered paper. There is never sideways
 * scroll:
 * - `open`: the prose stays centered whenever the trailing space already fits
 *   `--comment-reserve` (`clamp(9.5rem, 38cqi, 19rem)`, reaching the full
 *   `19rem` = 32px gap + 256px card + 16px pad at `COMMENT_MARGIN_FIT_WIDTH` /
 *   800px). On wider panes where centered prose leaves extra trailing space,
 *   cards expand up to `COMMENT_COLUMN_MAX_WIDTH` (360px) into that unused
 *   space without shifting the prose off-center. Only when the centered
 *   trailing space falls short does the prose shift left by that shortfall
 *   (stopping at the 3rem leading gutter, then narrowing smoothly with zero
 *   overlap).
 * - The remembered open/folded choice applies only in panes that fit the margin
 *   (`>= COMMENT_MARGIN_FIT_WIDTH`, 800px = 3rem lead + 28rem prose + 19rem
 *   margin). Narrower panes always start folded and track unfold locally.
 *
 * The chapter comments section below the document uses the same
 * `editorProseHorizontalInset` as `.ProseMirror`, so it aligns with the prose
 * in every margin state and leaves the trailing margin clear for tall cards.
 * It sits after `.ProseMirror`'s `pb-24` bottom breathing room so short
 * chapters still fill the first screen (`min-h-full`) while long chapters
 * flow smoothly into the comments without a half-screen gap.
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
 * (#744); wide panes stay symmetric around the centered 43.75rem column.
 *
 * Change any inset only by editing this file; never re-encode these classes
 * at a call site.
 */

import { cn } from "@/lib/utils";

export const COMMENT_COLUMN_WIDTH = 256;
export const COMMENT_COLUMN_MAX_WIDTH = 360;
export const COMMENT_COLUMN_GAP = 32;
export const COMMENT_COLUMN_RIGHT_PAD = 16;
const COMMENT_MIN_PROSE_WIDTH = 448;
/** Pane width where lead (48) + comfortable prose (448) + open margin (304) fit side by side. */
export const COMMENT_MARGIN_FIT_WIDTH =
  48 +
  COMMENT_MIN_PROSE_WIDTH +
  COMMENT_COLUMN_GAP +
  COMMENT_COLUMN_WIDTH +
  COMMENT_COLUMN_RIGHT_PAD;

const COMMENT_NARROW_RESERVE_MIN = 152;
const COMMENT_NARROW_RESERVE_MAX =
  COMMENT_COLUMN_GAP + COMMENT_COLUMN_WIDTH + COMMENT_COLUMN_RIGHT_PAD;

export function commentColumnMetrics(
  paneWidth: number,
  gutterRight = 0,
): {
  gap: number;
  width: number;
  rightPad: number;
} {
  if (paneWidth > 0 && paneWidth < COMMENT_MARGIN_FIT_WIDTH) {
    const reserve = Math.round(
      Math.max(COMMENT_NARROW_RESERVE_MIN, Math.min(COMMENT_NARROW_RESERVE_MAX, paneWidth * 0.38)),
    );
    const gap = paneWidth < 560 ? 8 : 16;
    const rightPad = paneWidth < 560 ? 8 : 12;
    const width = Math.min(COMMENT_COLUMN_WIDTH, Math.max(136, reserve - gap - rightPad));
    return { gap, width, rightPad };
  }
  const available =
    paneWidth > 0 && gutterRight > 0
      ? Math.floor(paneWidth - gutterRight - COMMENT_COLUMN_GAP - COMMENT_COLUMN_RIGHT_PAD)
      : COMMENT_COLUMN_WIDTH;
  return {
    gap: COMMENT_COLUMN_GAP,
    width: Math.max(COMMENT_COLUMN_WIDTH, Math.min(COMMENT_COLUMN_MAX_WIDTH, available)),
    rightPad: COMMENT_COLUMN_RIGHT_PAD,
  };
}

export type RightColumnGeometry = {
  containerWidth: number;
  proseRight: number;
  gutterRight: number;
  left: number;
  width: number;
};

/**
 * Measures the prose column's trailing edge and the right margin's horizontal
 * placement inside the editor scroll container. Shared by Comments and
 * References so toggling between them never jumps or changes width.
 */
export function measureRightColumn(scroll: HTMLElement, prose: HTMLElement): RightColumnGeometry {
  const { left: scrollLeftRect } = scroll.getBoundingClientRect();
  const x = scroll.scrollLeft - scrollLeftRect - scroll.clientLeft;
  const padRight = Number.parseFloat(getComputedStyle(prose).paddingRight) || 0;
  const proseRight = prose.getBoundingClientRect().right + x - padRight;
  let gutterRight = proseRight;
  for (const control of prose.querySelectorAll(".meridian-review-pair")) {
    gutterRight = Math.max(gutterRight, control.getBoundingClientRect().right + x);
  }
  const containerWidth = scroll.clientWidth;
  const { gap, width, rightPad } = commentColumnMetrics(containerWidth, gutterRight);
  const left =
    containerWidth > 0
      ? Math.min(gutterRight + gap, Math.max(0, containerWidth - width - rightPad))
      : gutterRight + gap;
  return { containerWidth, proseRight, gutterRight, left, width };
}

export const editorColumnChrome =
  "mx-auto w-full max-w-[51.75rem] px-4 @md:pr-8 @md:pl-12 @2xl:px-14 @3xl:px-16";

/**
 * Shared horizontal column alignment for `.ProseMirror`, document frontmatter
 * (`lead`), and the chapter comments section below it, responding to
 * `[data-comments-margin]` on the scroll pane.
 *
 * Feature CSS (note popouts, definition source prose, side-by-side review)
 * changes column padding by setting `--prose-lead`, `--prose-trail`, or
 * `--prose-pad-inline`, never `padding-*`. `editor.css` stays unlayered on
 * purpose: it refines the `prose-tokens` utility's descendant typography, and
 * inside `@layer components` those utility rules would win.
 */
export const editorProseHorizontalInset = cn(
  "[--prose-lead-default:3rem] [--prose-trail-default:2rem] @2xl:[--prose-lead-default:3.5rem] @2xl:[--prose-trail-default:3.5rem] @3xl:[--prose-lead-default:4rem] @3xl:[--prose-trail-default:4rem]",
  "[--prose-max:43.75rem]",
  "pl-[var(--prose-pad-inline,max(var(--prose-lead,var(--prose-lead-default)),calc((100%-var(--prose-max))/2)))]",
  "pr-[var(--prose-pad-inline,max(var(--prose-trail,var(--prose-trail-default)),calc((100%-var(--prose-max))/2)))]",
  "[[data-comments-margin=open]_&]:[--comment-reserve:clamp(9.5rem,38cqi,19rem)]",
  "[[data-comments-margin=open]_&]:pl-[var(--prose-pad-inline,max(3rem,min(calc((100%-var(--prose-max))/2),calc(100%-var(--prose-max)-var(--comment-reserve)))))]",
  "[[data-comments-margin=open]_&]:pr-[var(--prose-pad-inline,max(var(--comment-reserve),calc((100%-var(--prose-max))/2)))]",
);

/**
 * Fill chain for `EditorContent`, so the ProseMirror
 * node reaches the bottom of the scroll area — clicking below the last line
 * must land in the editor. Percentage `min-h-full` alone breaks here: a
 * min-height-driven parent is not a definite height, so the child's
 * percentage resolves to auto and the prose node collapses to its content.
 * Definite flex heights (a flexed item down the chain) are what make it resolve.
 * Basis `auto` and no shrink keep it at least as tall as its content: with
 * `flex-1` (basis 0) a long chapter overflowed the box and the chapter comments
 * section below drew over the text.
 */
export const editorColumnFill = "flex min-h-full flex-[1_0_auto] flex-col";

export const editorProseScrollPastEnd = "pb-[var(--prose-pb,6rem)]";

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
    "prose-tokens document-prose min-h-full shrink-0 cursor-text",
    editorProseHorizontalInset,
    editorProseScrollPastEnd,
    toolbar === "docked"
      ? "pt-[var(--prose-pt,1.25rem)]"
      : "pt-[var(--prose-pt,1.5rem)] md:pt-[var(--prose-pt,2rem)]",
  );
}
