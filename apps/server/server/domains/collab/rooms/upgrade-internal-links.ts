import { classifyLinkTarget, isInternalLinkTarget, storedLinkRef } from "@meridian/contracts";
import {
  blockOfText,
  COMMENT_STYLE_PREFIX,
  type DocKey,
  type InlineItem,
  type Marks,
  markNameOf,
  type NodeRule,
  type RoomDocs,
  readInline,
  replaceText,
  type ShapeSchema,
  StructureView,
  sameValue,
  shownUnits,
  type TextDocKey,
  type TextUnit,
  UNTRACKED_ORIGIN,
} from "@meridian/document-model";
import type { LoroDoc } from "loro-crdt";

const INLINE_STYLE_KEY = "inline";
const LINK_MARK_KEY = "link";

interface InternalLinkAttrs {
  href: string;
  ref: string | null;
  title: string | null;
}

function internalLinkOf(unit: TextUnit): InternalLinkAttrs | null {
  if (unit.inline !== undefined) return null;
  const raw = unit.stored[LINK_MARK_KEY];
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const href = typeof record.href === "string" ? record.href : "";
  const target = classifyLinkTarget(href);
  if (!target || !isInternalLinkTarget(target)) return null;
  return {
    href,
    ref: storedLinkRef(record.ref),
    title: record.title == null ? null : String(record.title),
  };
}

function sameLink(left: InternalLinkAttrs, right: InternalLinkAttrs): boolean {
  return left.href === right.href && left.ref === right.ref && left.title === right.title;
}

function mergedMarksForRun(slice: readonly TextUnit[], rule: NodeRule): Marks {
  const out: Record<string, unknown> = {};
  const first = slice[0];
  if (!first) return out;

  // Whole-run non-link, non-comment marks survive only when present with the same value on every unit.
  for (const [key, value] of Object.entries(first.stored)) {
    if (
      key === INLINE_STYLE_KEY ||
      key === LINK_MARK_KEY ||
      key.startsWith(COMMENT_STYLE_PREFIX) ||
      value == null
    ) {
      continue;
    }
    if (!rule.allowsMark(markNameOf(key))) continue;
    if (slice.every((unit) => sameValue(unit.stored[key], value))) {
      out[key] = value;
    }
  }

  // Comment marks survive as the union across the run so comments anchored to any part of the label stay attached.
  if (rule.allowsMark("comment")) {
    for (const unit of slice) {
      for (const [key, value] of Object.entries(unit.stored)) {
        if (key.startsWith(COMMENT_STYLE_PREFIX) && value) {
          out[key] = true;
        }
      }
    }
  }

  return out;
}

/**
 * Rewrites every maximal run of text units carrying an internal `link` mark in
 * `doc` into a single `reference` inline atom sentinel. Right-to-left, in place,
 * keeping stored `ref`s verbatim. Returns true if any run was rewritten.
 */
export function upgradeTextDocInternalLinks(
  doc: LoroDoc,
  rule: NodeRule,
  shape: ShapeSchema,
): boolean {
  if (!rule.allowsInline("reference")) return false;
  const units = shownUnits(doc, rule, shape);
  const runs: Array<{ from: number; to: number; link: InternalLinkAttrs }> = [];

  for (let index = 0; index < units.length; ) {
    const link = internalLinkOf(units[index]);
    if (!link) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < units.length) {
      const next = internalLinkOf(units[end]);
      if (!next || !sameLink(link, next)) break;
      end += 1;
    }
    runs.push({ from: index, to: end, link });
    index = end;
  }

  if (runs.length === 0) return false;

  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const { from, to, link } = runs[index];
    const slice = units.slice(from, to);
    const label = slice.map((unit) => unit.ch).join("");
    const marks = mergedMarksForRun(slice, rule);
    replaceText(doc, { rule, shape }, from, to, [
      {
        kind: "inline",
        node: "reference",
        attrs: {
          href: link.href,
          ref: link.ref,
          title: link.title,
          label,
        },
        marks,
      },
    ]);
  }

  return true;
}

/**
 * Upgrades all owned text docs in `docs`, committing each changed text doc
 * outside Undo tracking. Structure docs are untouched. Returns the keys of
 * text docs that changed.
 */
export function upgradeRoomDocsInternalLinks(docs: RoomDocs): DocKey[] {
  const view = new StructureView(docs);
  const changed: DocKey[] = [];
  for (const [docKey, textDoc] of docs.ownedTexts()) {
    const nodeName = view.node(blockOfText(docKey));
    const rule = nodeName ? docs.shape.node(nodeName) : undefined;
    if (!rule) continue;
    if (upgradeTextDocInternalLinks(textDoc, rule, docs.shape)) {
      docs.commit(textDoc, { origin: UNTRACKED_ORIGIN });
      changed.push(docKey);
    }
  }
  return changed;
}

export function snapshotOwnedInline(docs: RoomDocs): Map<TextDocKey, readonly InlineItem[]> {
  const view = new StructureView(docs);
  const out = new Map<TextDocKey, readonly InlineItem[]>();
  for (const [docKey, textDoc] of docs.ownedTexts()) {
    const nodeName = view.node(blockOfText(docKey));
    const rule = nodeName ? docs.shape.node(nodeName) : undefined;
    if (!rule?.allowsInline("reference")) continue;
    out.set(docKey, readInline(textDoc, rule, docs.shape));
  }
  return out;
}

/**
 * After forwarding a Live upgrade into a fork, reconcile any owned text doc
 * whose inline content drifted (e.g. Live's upgrade inserted a sentinel for a
 * link the fork had already deleted or independently upgraded).
 */
export function reconcileOwnedInline(
  docs: RoomDocs,
  desired: ReadonlyMap<TextDocKey, readonly InlineItem[]>,
): TextDocKey[] {
  const view = new StructureView(docs);
  const changed: TextDocKey[] = [];
  for (const [docKey, want] of desired) {
    const textDoc = docs.doc(docKey);
    if (!textDoc) continue;
    const nodeName = view.node(blockOfText(docKey));
    const rule = nodeName ? docs.shape.node(nodeName) : undefined;
    if (!rule) continue;
    const current = readInline(textDoc, rule, docs.shape);
    if (sameValue(current, want)) continue;
    const units = shownUnits(textDoc, rule, docs.shape);
    replaceText(textDoc, { rule, shape: docs.shape }, 0, units.length, want);
    docs.commit(textDoc, { origin: UNTRACKED_ORIGIN });
    changed.push(docKey);
  }
  return changed;
}
