import { t } from "@lingui/core/macro";
import { type RoomDocs, readDocument, type ShapeBlock } from "@meridian/document-model";
import { blocksOf, inlineNodes, loroSyncKey, nodeOf } from "@meridian/loro-prosemirror";
import { type Editor, Extension } from "@tiptap/core";
import { DOMSerializer, type Node, type Schema } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { ReactRenderer } from "@tiptap/react";
import { PropertiesReviewView } from "@/components/properties/PropertiesReviewView";
import {
  blockText,
  draftDifferenceRows,
  fileDifferenceRows,
  type ReviewParagraph,
  type ReviewRow,
  reviewRows,
  takenBlockId,
  textHash,
} from "./review-rows";

export type ReviewVerdict = "apply" | "discard";

export type ReviewChangesConfig = {
  layout: "inline" | "side" | "count";
  swapped: boolean;
  against: "live" | "draft" | "file";
  target: string;
  reference: RoomDocs | null;
  referenceLabel: string;
  draftLabel: string;
  draftId: string;
  focus: string | null;
  hidden: ReadonlySet<string>;
  canApply?: boolean;
  canDiscard?: boolean;
  labels: {
    apply: string;
    discard: string;
    restore: string;
    take: string;
    moved: string;
    restyled: string;
    commented: string;
    image: string;
    swapColumns: string;
  };
  press: (verdict: ReviewVerdict, row: ReviewRow) => void;
  take: (row: ReviewRow) => void;
  focusRow: (row: ReviewRow) => void;
  swapSides: () => void;
  onRows: (rows: readonly ReviewRow[]) => void;
};

type ReviewState = {
  config: ReviewChangesConfig | null;
  rows: readonly ReviewRow[];
  decorations: DecorationSet;
};

type ReviewMeta = { config: ReviewChangesConfig | null } | { rows: readonly ReviewRow[] };

export const reviewChangesKey = new PluginKey<ReviewState>("review-changes");
const SETTLE_MS = 150;

export function setReviewChanges(view: EditorView, config: ReviewChangesConfig | null): void {
  view.dispatch(
    view.state.tr
      .setMeta(reviewChangesKey, { config } satisfies ReviewMeta)
      .setMeta("addToHistory", false),
  );
}

function blockPositions(doc: Node): Map<string, number> {
  const positions = new Map<string, number>();
  doc.descendants((node, pos) => {
    if (typeof node.attrs.id === "string") positions.set(node.attrs.id, pos);
    return !node.isTextblock;
  });
  return positions;
}

function createTextMapper(node: Node, pos: number) {
  const map: {
    offset: number;
    textLength: number;
    pos: number;
    pmLength: number;
    atom: boolean;
  }[] = [];
  let offset = 0;
  node.forEach((child, childOffset) => {
    if (child.isText) {
      const length = child.text?.length ?? 0;
      map.push({
        offset,
        textLength: length,
        pos: pos + 1 + childOffset,
        pmLength: length,
        atom: false,
      });
      offset += length;
    } else if (child.type.name === "reference") {
      const length = String(child.attrs.label ?? "").length;
      map.push({
        offset,
        textLength: length,
        pos: pos + 1 + childOffset,
        pmLength: child.nodeSize,
        atom: true,
      });
      offset += length;
    }
  });
  return (text: number, side: "start" | "end") => {
    for (const run of map) {
      if (text > run.offset + run.textLength) continue;
      if (!run.atom) return run.pos + Math.max(0, text - run.offset);
      if (text <= run.offset) return run.pos;
      if (text < run.offset + run.textLength) {
        return side === "start" ? run.pos : run.pos + run.pmLength;
      }
      return run.pos + run.pmLength;
    }
    const last = map.at(-1);
    return last ? last.pos + last.pmLength : pos + 1;
  };
}

function textRanges(
  at: (text: number, side: "start" | "end") => number,
  spans: readonly (readonly [number, number])[],
) {
  const ranges: [number, number][] = [];
  for (const [from, to] of spans) {
    if (to <= from) continue;
    const start = at(from, "start");
    const end = at(to, "end");
    if (end > start) ranges.push([start, end]);
  }
  return ranges;
}

function addedSpans(paragraph: ReviewParagraph): [number, number][] {
  const spans: [number, number][] = [];
  let offset = 0;
  for (const part of paragraph.words) {
    if (part.kind === "removed") continue;
    if (part.kind === "added") spans.push([offset, offset + part.text.length]);
    offset += part.text.length;
  }
  return spans;
}

function removedSpans(paragraph: ReviewParagraph): [number, number][] {
  const spans: [number, number][] = [];
  let offset = 0;
  for (const part of paragraph.words) {
    if (part.kind === "added") continue;
    if (part.kind === "removed") spans.push([offset, offset + part.text.length]);
    offset += part.text.length;
  }
  return spans;
}

function inlineDeletionRuns(paragraph: ReviewParagraph): { offset: number; text: string }[] {
  const runs: { offset: number; text: string }[] = [];
  let offset = 0;
  for (const part of paragraph.words) {
    if (part.kind === "removed") {
      const prev = runs.at(-1);
      if (prev && prev.offset === offset) prev.text += part.text;
      else runs.push({ offset, text: part.text });
    } else {
      offset += part.text.length;
    }
  }
  return runs;
}

function inlineDeletionSpan(text: string, focused: boolean) {
  return () => {
    const span = document.createElement("span");
    span.className = `meridian-review-del meridian-review-del-inline${focused ? " is-focused" : ""}`;
    span.contentEditable = "false";
    span.textContent = text;
    return span;
  };
}

function stripSerializedIds(root: HTMLElement): void {
  if (root.hasAttribute("id")) root.removeAttribute("id");
  for (const el of root.querySelectorAll("[id]")) el.removeAttribute("id");
}

function wrapDomRemovedSpans(
  root: HTMLElement,
  spans: readonly (readonly [number, number])[],
): void {
  if (spans.length === 0) return;
  const targets: { node: Text | HTMLElement; length: number; isAtom: boolean }[] = [];
  const walk = (parent: globalThis.Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === globalThis.Node.TEXT_NODE) {
        const text = child as Text;
        if (text.data.length > 0)
          targets.push({ node: text, length: text.data.length, isAtom: false });
      } else if (child instanceof HTMLElement) {
        if (child.hasAttribute("data-reference")) {
          const label = child.getAttribute("data-label") ?? child.textContent ?? "";
          targets.push({ node: child, length: label.length, isAtom: true });
        } else {
          walk(child);
        }
      }
    }
  };
  walk(root);

  let cursor = 0;
  let spanIdx = 0;
  for (const target of targets) {
    const start = cursor;
    const end = cursor + target.length;
    cursor = end;
    while (spanIdx < spans.length && spans[spanIdx][1] <= start) spanIdx++;
    if (spanIdx >= spans.length) break;

    if (target.isAtom) {
      const [sFrom, sTo] = spans[spanIdx];
      if (sFrom < end && sTo > start) {
        const wrapper = document.createElement("span");
        wrapper.className = "meridian-review-del";
        target.node.parentNode?.insertBefore(wrapper, target.node);
        wrapper.append(target.node);
      }
      continue;
    }

    const textNode = target.node as Text;
    const raw = textNode.data;
    const pieces: globalThis.Node[] = [];
    let local = 0;
    let i = spanIdx;
    while (i < spans.length && spans[i][0] < end) {
      const [sFrom, sTo] = spans[i];
      const clipFrom = Math.max(0, sFrom - start);
      const clipTo = Math.min(raw.length, sTo - start);
      if (clipFrom > local) pieces.push(document.createTextNode(raw.slice(local, clipFrom)));
      if (clipTo > clipFrom) {
        const del = document.createElement("span");
        del.className = "meridian-review-del";
        del.textContent = raw.slice(clipFrom, clipTo);
        pieces.push(del);
      }
      local = Math.max(local, clipTo);
      if (sTo <= end) i++;
      else break;
    }
    if (pieces.length > 0) {
      if (local < raw.length) pieces.push(document.createTextNode(raw.slice(local)));
      const frag = document.createDocumentFragment();
      for (const piece of pieces) frag.append(piece);
      textNode.parentNode?.replaceChild(frag, textNode);
    }
    spanIdx = i;
  }
}

function serializePmNode(schema: Schema, pmNode: Node): HTMLElement | null {
  try {
    const serialized = DOMSerializer.fromSchema(schema).serializeNode(pmNode);
    if (serialized instanceof HTMLElement) {
      stripSerializedIds(serialized);
      return serialized;
    }
  } catch {
    // Fall back to plain element below if schema serialization fails.
  }
  return null;
}

function blockElement(level: number): HTMLElement {
  return document.createElement(level ? `h${Math.min(6, Math.max(1, level))}` : "p");
}

function blockReference(
  schema: Schema,
  block: ShapeBlock,
  removed: boolean,
  labels: ReviewChangesConfig["labels"],
) {
  if (block.node === "horizontal_rule") {
    const rule = document.createElement("hr");
    rule.className = `meridian-review-ref${removed ? " meridian-review-del" : ""}`;
    return rule;
  }
  if (block.node === "figure") {
    const element = document.createElement("p");
    element.className = "meridian-review-ref";
    const text = String(block.attrs.caption || block.attrs.alt || "") || labels.image;
    if (!removed) element.textContent = text;
    else {
      const span = document.createElement("span");
      span.className = "meridian-review-del";
      span.textContent = text;
      element.append(span);
    }
    return element;
  }
  const serialized = serializePmNode(schema, nodeOf(schema, block));
  if (serialized) {
    serialized.classList.add("meridian-review-ref");
    if (removed) serialized.classList.add("meridian-review-del-block");
    return serialized;
  }
  const element = document.createElement("p");
  element.className = "meridian-review-ref";
  const text = [...textOf([block]).values()].join(" ");
  if (!removed) element.textContent = text;
  else {
    const span = document.createElement("span");
    span.className = "meridian-review-del";
    span.textContent = text;
    element.append(span);
  }
  return element;
}

function referenceElement(
  schema: Schema,
  paragraph: ReviewParagraph,
  labels: ReviewChangesConfig["labels"],
): HTMLElement {
  const live = paragraph.reference;
  if (live && live.kind !== "text")
    return blockReference(schema, live, paragraph.kind === "removed", labels);
  if (!live) {
    const empty = document.createElement("p");
    empty.className = "meridian-review-ref";
    return empty;
  }
  const serialized = serializePmNode(schema, nodeOf(schema, live));
  if (serialized) {
    serialized.classList.add("meridian-review-ref");
    if (paragraph.kind === "removed") {
      const fullLength = blockText(live).length;
      if (fullLength > 0) wrapDomRemovedSpans(serialized, [[0, fullLength]]);
    } else if (paragraph.kind === "edited") {
      wrapDomRemovedSpans(serialized, removedSpans(paragraph));
    }
    return serialized;
  }
  const element = blockElement(Number(live.attrs.level ?? 0));
  element.className = "meridian-review-ref";
  if (paragraph.kind === "removed") {
    const removed = document.createElement("span");
    removed.className = "meridian-review-del";
    removed.textContent = blockText(live);
    element.append(removed);
    return element;
  }
  if (paragraph.kind === "edited")
    for (const part of paragraph.words) {
      if (part.kind === "added") continue;
      if (part.kind === "same") element.append(part.text);
      else {
        const removed = document.createElement("span");
        removed.className = "meridian-review-del";
        removed.textContent = part.text;
        element.append(removed);
      }
    }
  else element.textContent = blockText(live);
  return element;
}

function noteElement(paragraph: ReviewParagraph, config: ReviewChangesConfig): HTMLElement {
  const note = document.createElement("p");
  note.className = "meridian-review-ref meridian-review-note";
  const tag = document.createElement("span");
  tag.className = "meridian-review-tag";
  tag.textContent =
    paragraph.kind === "moved"
      ? config.labels.moved
      : paragraph.kind === "commented"
        ? config.labels.commented
        : config.labels.restyled;
  note.append(tag);
  return note;
}

const textUnchanged = (paragraph: ReviewParagraph) =>
  paragraph.kind === "moved" || paragraph.kind === "restyled" || paragraph.kind === "commented";

/**
 * What a row's widget draws: its target, the reference's text, the words marked, the actions and
 * their labels. A widget whose key holds still is reused as it is, click handlers included, so
 * anything it draws must be in the key.
 */
function drawnKey(row: ReviewRow, config: ReviewChangesConfig, focused: boolean): string {
  const parts = [
    config.target,
    String(focused),
    String(row.removed),
    String(config.canApply ?? true),
    String(config.canDiscard ?? true),
    ...Object.values(config.labels),
  ];
  for (const paragraph of row.paragraphs) {
    const reference = paragraph.reference;
    parts.push(paragraph.id, paragraph.kind, paragraph.before ?? "");
    if (reference)
      parts.push(
        reference.node,
        JSON.stringify(reference.attrs),
        reference.kind === "text" ? blockText(reference) : [...textOf([reference]).values()].join(),
      );
    for (const word of paragraph.words) parts.push(word.kind, word.text);
  }
  return `${row.id}:${textHash(parts.join("\u0000")).toString(36)}`;
}

function hasPairActions(config: ReviewChangesConfig): boolean {
  if (config.against === "file") return false;
  if (config.against === "draft") return true;
  return config.canDiscard !== false || config.canApply !== false;
}

function pairElement(row: ReviewRow, config: ReviewChangesConfig): HTMLElement | null {
  if (config.against === "file") return null;
  const pair = document.createElement("span");
  pair.className = "meridian-review-pair";
  const button = (kind: string, label: string, glyph: string, act: () => void) => {
    const element = document.createElement("button");
    element.type = "button";
    element.className = `meridian-review-act meridian-review-${kind}`;
    element.setAttribute("aria-label", label);
    element.title = label;
    element.dataset.glyph = glyph;
    element.addEventListener("mousedown", (event) => event.preventDefault());
    element.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      act();
    });
    return element;
  };
  if (config.against === "draft") {
    const take = button("take", config.labels.take, "take", () => config.take(row));
    take.textContent = config.labels.take;
    pair.append(take);
    return pair;
  }
  const buttons = [
    ...(config.canDiscard === false
      ? []
      : [
          button(
            "discard",
            row.removed ? config.labels.restore : config.labels.discard,
            row.removed ? "restore" : "discard",
            () => config.press("discard", row),
          ),
        ]),
    ...(config.canApply === false
      ? []
      : [button("apply", config.labels.apply, "apply", () => config.press("apply", row))]),
  ];
  if (buttons.length === 0) return null;
  pair.append(...buttons);
  return pair;
}

function cellOf(row: ReviewRow, config: ReviewChangesConfig, focused: boolean, view: EditorView) {
  const cell = document.createElement("div");
  cell.className = `meridian-review-chg${focused ? " is-focused" : ""}`;
  cell.contentEditable = "false";
  cell.dataset.reviewRow = row.id;
  cell.addEventListener("mousedown", (event) => {
    if ((event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    config.focusRow(row);
    view.focus();
  });
  return cell;
}

function isFrontmatterParagraph(
  paragraph: ReviewParagraph,
  doc: Node,
  positions: ReadonlyMap<string, number>,
): boolean {
  if (paragraph.reference?.node === "frontmatter") return true;
  const pos = positions.get(paragraph.id);
  return pos !== undefined && doc.nodeAt(pos)?.type.name === "frontmatter";
}

const removedPropertiesViews = new WeakMap<globalThis.Node, ReactRenderer[]>();

function appendRemovedProperties(cell: HTMLElement, editor: Editor, paragraph: ReviewParagraph) {
  const reference = paragraph.reference;
  if (paragraph.kind !== "removed" || reference?.kind !== "text") return;
  const renderer = new ReactRenderer(PropertiesReviewView, {
    editor,
    props: { beforeText: blockText(reference), afterText: null },
    className: "meridian-review-ref",
  });
  const mounted = removedPropertiesViews.get(cell) ?? [];
  mounted.push(renderer);
  removedPropertiesViews.set(cell, mounted);
  cell.append(renderer.element);
}

function canRenderInlineParagraph(
  paragraph: ReviewParagraph,
  doc: Node,
  positions: ReadonlyMap<string, number>,
): boolean {
  if (paragraph.kind !== "edited" && paragraph.kind !== "added") return false;
  const pos = positions.get(paragraph.id);
  if (pos === undefined) return false;
  const node = doc.nodeAt(pos);
  if (!node?.isTextblock || node.type.name === "frontmatter") return false;
  if (paragraph.kind === "added") return true;
  const ref = paragraph.reference;
  if (ref?.kind !== "text") return false;
  if (node.type.name !== ref.node) return false;
  if (
    node.type.name === "heading" &&
    Number(node.attrs.level ?? 0) !== Number(ref.attrs.level ?? 0)
  )
    return false;
  return true;
}

function paragraphWidget(
  editor: Editor,
  schema: Schema,
  row: ReviewRow,
  paragraph: ReviewParagraph,
  config: ReviewChangesConfig,
  focused: boolean,
  withPair: boolean,
  doc: Node,
  positions: ReadonlyMap<string, number>,
) {
  return (view: EditorView) => {
    const wrap = cellOf(row, config, focused, view);
    if (paragraph.kind === "removed") wrap.classList.add("meridian-review-removed");
    if (isFrontmatterParagraph(paragraph, doc, positions)) {
      appendRemovedProperties(wrap, editor, paragraph);
    } else if (textUnchanged(paragraph)) {
      wrap.append(noteElement(paragraph, config));
    } else if (paragraph.kind !== "added") {
      wrap.append(referenceElement(schema, paragraph, config.labels));
    }
    const pair = withPair ? pairElement(row, config) : null;
    if (pair) wrap.append(pair);
    return wrap;
  };
}

function sideCell(
  editor: Editor,
  schema: Schema,
  row: ReviewRow,
  paragraph: ReviewParagraph,
  config: ReviewChangesConfig,
  focused: boolean,
  first: boolean,
  doc: Node,
  positions: ReadonlyMap<string, number>,
) {
  return (view: EditorView) => {
    const cell = cellOf(row, config, focused, view);
    if (paragraph.kind === "removed") cell.classList.add("meridian-review-removed");
    if (paragraph.kind === "added") cell.classList.add("meridian-review-is-empty");
    if (isFrontmatterParagraph(paragraph, doc, positions)) {
      if (paragraph.kind === "removed") appendRemovedProperties(cell, editor, paragraph);
      else cell.append(emptyCell());
    } else {
      cell.append(
        paragraph.kind === "added"
          ? emptyCell()
          : referenceElement(schema, paragraph, config.labels),
      );
      if (textUnchanged(paragraph)) cell.append(noteElement(paragraph, config));
    }
    const pair = first ? pairElement(row, config) : null;
    if (pair) cell.append(pair);
    return cell;
  };
}

function emptyCell(): HTMLElement {
  const element = document.createElement("div");
  element.className = "meridian-review-empty";
  element.setAttribute("aria-hidden", "true");
  return element;
}

function draftHole() {
  const element = document.createElement("div");
  element.className = "meridian-review-hole";
  element.contentEditable = "false";
  element.setAttribute("aria-hidden", "true");
  return element;
}

function sideHeaderWidget(config: ReviewChangesConfig) {
  return () => {
    const header = document.createElement("div");
    header.className = "meridian-review-side-header";
    header.contentEditable = "false";

    const left = document.createElement("span");
    left.className = `meridian-review-side-label${config.swapped ? " is-draft" : ""}`;
    left.textContent = config.swapped ? config.draftLabel : config.referenceLabel;

    const swap = document.createElement("button");
    swap.type = "button";
    swap.className = "meridian-review-swap";
    swap.setAttribute("aria-label", config.labels.swapColumns);
    swap.title = config.labels.swapColumns;
    swap.addEventListener("mousedown", (event) => event.preventDefault());
    swap.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      config.swapSides();
    });

    const right = document.createElement("span");
    right.className = `meridian-review-side-label${config.swapped ? "" : " is-draft"}`;
    right.textContent = config.swapped ? config.referenceLabel : config.draftLabel;

    header.append(left, swap, right);
    return header;
  };
}

function sideReference(schema: Schema, liveBlock: ShapeBlock | undefined, node: Node) {
  return () => {
    const wrap = document.createElement("div");
    wrap.className = "meridian-review-same";
    wrap.contentEditable = "false";
    if (node.type.name === "frontmatter") {
      const label = document.createElement("p");
      label.className = "meridian-review-frontmatter-label";
      label.textContent = t`Properties`;
      wrap.append(label);
      return wrap;
    }
    const pmNode = liveBlock ? nodeOf(schema, liveBlock) : node;
    const serialized = serializePmNode(schema, pmNode);
    if (serialized) {
      wrap.append(serialized);
      return wrap;
    }
    const fallback = blockElement(Number(node.attrs.level ?? 0));
    fallback.textContent = node.textContent;
    wrap.append(fallback);
    return wrap;
  };
}

const reviewCellEvents = {
  destroy(dom: globalThis.Node) {
    for (const renderer of removedPropertiesViews.get(dom) ?? []) renderer.destroy();
    removedPropertiesViews.delete(dom);
  },
  ignoreSelection: true,
  stopEvent: (event: Event) =>
    event.target instanceof Element && event.target.closest("button") !== null,
};

function buildDecorations(
  editor: Editor,
  state: EditorState,
  config: ReviewChangesConfig,
  rows: readonly ReviewRow[],
): DecorationSet {
  const doc = state.doc;
  const schema = state.schema;
  const side = config.layout === "side";
  const positions = blockPositions(doc);
  const decorations: Decoration[] = [];
  const rowed = new Set<string>();
  let order = -10_000;

  if (side) {
    decorations.push(
      Decoration.widget(0, sideHeaderWidget(config), {
        side: -100_000,
        key: `side-header:${config.referenceLabel}:${config.draftLabel}:${String(config.swapped)}:${config.labels.swapColumns}`,
        ignoreSelection: true,
        stopEvent: (event: Event) =>
          event.target instanceof Element && event.target.closest("button") !== null,
      }),
    );
  }

  for (const row of rows) {
    if (config.hidden.has(row.id)) continue;
    const focused = row.id === config.focus;
    const tone = focused ? " is-focused" : "";
    const drawn = drawnKey(row, config, focused);
    let pairPlaced = false;

    row.paragraphs.forEach((paragraph, index) => {
      const inlinePara = !side && canRenderInlineParagraph(paragraph, doc, positions);
      if (side) {
        const before = paragraph.before === null ? undefined : positions.get(paragraph.before);
        const at = before ?? doc.content.size;
        const removed = paragraph.kind === "removed";
        const key = `review:${paragraph.id}:${drawn}`;
        const cell = sideCell(
          editor,
          schema,
          row,
          paragraph,
          config,
          focused,
          index === 0,
          doc,
          positions,
        );
        decorations.push(
          Decoration.widget(at, cell, {
            side: removed ? order++ : -1,
            key,
            ...reviewCellEvents,
          }),
        );
        if (removed)
          decorations.push(
            Decoration.widget(at, draftHole, {
              side: order++,
              key: `hole:${paragraph.id}`,
              ignoreSelection: true,
            }),
          );
      } else if (!inlinePara) {
        const before =
          paragraph.kind === "removed"
            ? paragraph.before === null
              ? undefined
              : positions.get(paragraph.before)
            : positions.get(paragraph.id);
        const at =
          before ?? (row.anchor ? positions.get(row.anchor) : undefined) ?? doc.content.size;
        const withPair = !pairPlaced;
        if (withPair) pairPlaced = true;
        decorations.push(
          Decoration.widget(
            at,
            paragraphWidget(
              editor,
              schema,
              row,
              paragraph,
              config,
              focused,
              withPair,
              doc,
              positions,
            ),
            {
              side: paragraph.kind === "removed" ? order++ : -1,
              key: `review:${paragraph.id}:${String(withPair)}:${drawn}`,
              ...reviewCellEvents,
            },
          ),
        );
      }

      if (paragraph.kind === "removed") return;
      const pos = positions.get(paragraph.id);
      if (pos === undefined) return;
      const node = doc.nodeAt(pos);
      if (!node) return;
      rowed.add(paragraph.id);
      const addedBlock = paragraph.kind === "added" ? " meridian-review-added" : "";
      const inlineRowClass = inlinePara ? " meridian-review-inline-row" : "";
      decorations.push(
        Decoration.node(pos, pos + node.nodeSize, {
          class: `meridian-review-draft${addedBlock}${inlineRowClass}${tone}`,
          "data-review-row": row.id,
        }),
      );
      if (inlinePara && !pairPlaced && hasPairActions(config)) {
        pairPlaced = true;
        decorations.push(
          Decoration.widget(
            pos + node.nodeSize - 1,
            () => pairElement(row, config) ?? document.createElement("span"),
            {
              side: 1000,
              key: `pair:${drawn}`,
              ...reviewCellEvents,
            },
          ),
        );
      }
      if (!node.isTextblock || node.type.name === "frontmatter") return;
      if (paragraph.kind === "added") return;
      const atOffset = createTextMapper(node, pos);
      const spans = addedSpans(paragraph);
      for (const [from, to] of textRanges(atOffset, spans))
        decorations.push(Decoration.inline(from, to, { class: `meridian-review-ins${tone}` }));

      if (inlinePara && paragraph.kind === "edited") {
        for (const run of inlineDeletionRuns(paragraph)) {
          const pmPos = atOffset(run.offset, "start");
          decorations.push(
            Decoration.widget(pmPos, inlineDeletionSpan(run.text, focused), {
              side: -1,
              key: `del:${row.id}:${paragraph.id}:${run.offset}:${String(focused)}:${textHash(run.text).toString(36)}`,
              ignoreSelection: true,
            }),
          );
        }
      }
    });
  }

  if (side) {
    const reference = referenceOf(state, config);
    const liveBlocks = new Map<string, ShapeBlock>();
    if (reference) {
      for (const block of readDocument(reference)) liveBlocks.set(block.id, block);
    }
    doc.forEach((node, offset) => {
      const id = node.attrs.id;
      if (typeof id === "string" && rowed.has(id)) return;
      const liveBlock = typeof id === "string" ? liveBlocks.get(id) : undefined;
      const text = liveBlock ? [...textOf([liveBlock]).values()].join("\n") : node.textContent;
      decorations.push(
        Decoration.widget(offset, sideReference(schema, liveBlock, node), {
          side: -1,
          key: `same:${id}:${node.type.name}${node.attrs.level ?? ""}:${textHash(text).toString(36)}`,
          ignoreSelection: true,
        }),
      );
    });
  }
  return DecorationSet.create(doc, decorations);
}

function textOf(blocks: readonly ShapeBlock[]): Map<string, string> {
  const texts = new Map<string, string>();
  for (const block of blocks)
    texts.set(
      block.id,
      block.kind === "text" ? blockText(block) : [...textOf(block.children).values()].join("\n"),
    );
  return texts;
}

function referenceOf(state: EditorState, config: ReviewChangesConfig): RoomDocs | null {
  if (config.against !== "live") return config.reference;
  return loroSyncKey.getState(state)?.docs?.live ?? null;
}

function readRows(state: EditorState, config: ReviewChangesConfig): ReviewRow[] | null {
  const docs = loroSyncKey.getState(state)?.docs;
  if (!docs?.live) return null;
  const reference = referenceOf(state, config);
  if (!reference) return [];
  const fork = blocksOf(state.doc);
  if (config.against === "draft")
    return draftDifferenceRows(readDocument(reference), fork, {
      own: config.draftId,
      other: config.target,
    });
  if (config.against === "file") return fileDifferenceRows(readDocument(reference), fork);
  return reviewRows(docs, readDocument(reference), fork);
}

function positionOf(doc: Node, id: string): number | null {
  return blockPositions(doc).get(id) ?? null;
}

export function takeRow(view: EditorView, row: ReviewRow, draftId: string): void {
  const { schema } = view.state;
  const tr = view.state.tr;
  for (const paragraph of [...row.paragraphs].reverse()) {
    const doc = tr.doc;
    if (paragraph.kind === "removed" && paragraph.reference) {
      const id = takenBlockId(paragraph.id, draftId);
      if (positionOf(doc, id) !== null) continue;
      const before = paragraph.before === null ? null : positionOf(doc, paragraph.before);
      const node = nodeOf(schema, { ...paragraph.reference, id });
      tr.insert(before ?? doc.content.size, node);
      continue;
    }
    const pos = positionOf(doc, paragraph.id);
    const node = pos === null ? null : doc.nodeAt(pos);
    if (pos === null || !node) continue;
    if (paragraph.kind === "added") {
      tr.delete(pos, pos + node.nodeSize);
      continue;
    }
    const reference = paragraph.reference;
    if (reference?.kind !== "text") continue;
    if (nodeOf(schema, { ...reference, id: node.attrs.id }).eq(node)) continue;
    tr.replaceWith(pos + 1, pos + node.nodeSize - 1, inlineNodes(schema, reference.inline));
    tr.setNodeMarkup(pos, schema.nodes[reference.node], { ...reference.attrs, id: node.attrs.id });
  }
  if (tr.docChanged) view.dispatch(tr);
}

export function isVisibleReview(
  config: ReviewChangesConfig | null | undefined,
): config is ReviewChangesConfig {
  return !!config && config.layout !== "count";
}

export const ReviewChangesExtension = Extension.create({
  name: "reviewChanges",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin<ReviewState>({
        key: reviewChangesKey,
        state: {
          init: () => ({ config: null, rows: [], decorations: DecorationSet.empty }),
          apply(tr, prior, _old, next) {
            const meta = tr.getMeta(reviewChangesKey) as ReviewMeta | undefined;
            if (meta && "config" in meta) {
              const same =
                meta.config &&
                prior.config?.target === meta.config.target &&
                prior.config.reference === meta.config.reference;
              const rows = same ? prior.rows : [];
              return {
                config: meta.config,
                rows,
                decorations: isVisibleReview(meta.config)
                  ? buildDecorations(editor, next, meta.config, rows)
                  : DecorationSet.empty,
              };
            }
            if (meta && "rows" in meta && prior.config)
              return {
                ...prior,
                rows: meta.rows,
                decorations: isVisibleReview(prior.config)
                  ? buildDecorations(editor, next, prior.config, meta.rows)
                  : DecorationSet.empty,
              };
            if (!tr.docChanged || !isVisibleReview(prior.config)) return prior;
            return { ...prior, decorations: prior.decorations.map(tr.mapping, tr.doc) };
          },
        },
        props: {
          decorations: (state) => reviewChangesKey.getState(state)?.decorations,
          attributes: (state): Record<string, string> => {
            const config = reviewChangesKey.getState(state)?.config;
            if (!isVisibleReview(config)) return {};
            const swapped =
              config.layout === "side" && config.swapped ? " meridian-review-swapped" : "";
            return { class: `meridian-review meridian-review-${config.layout}${swapped}` };
          },
          handleDOMEvents: {
            mousedown(view, event) {
              const target = event.target;
              if (!(target instanceof Element) || target.closest("button")) return false;
              const rowEl = target.closest<HTMLElement>("[data-review-row]");
              const rowId = rowEl?.dataset.reviewRow;
              if (!rowId) return false;
              const state = reviewChangesKey.getState(view.state);
              if (!state?.config || !isVisibleReview(state.config)) return false;
              const row = state.rows.find((r) => r.id === rowId);
              if (row && state.config.focus !== row.id) state.config.focusRow(row);
              return false;
            },
          },
        },
        view: () => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          let shownConfig: ReviewChangesConfig | null = null;
          let watched: RoomDocs | null = null;
          let unwatch = () => {};
          const read = (view: EditorView) => {
            timer = undefined;
            if (view.isDestroyed) return;
            const state = reviewChangesKey.getState(view.state);
            if (!state?.config) return;
            const rows = readRows(view.state, state.config) ?? [];
            state.config.onRows(rows);
            view.dispatch(
              view.state.tr
                .setMeta(reviewChangesKey, { rows } satisfies ReviewMeta)
                .setMeta("addToHistory", false),
            );
          };
          const readSoon = (view: EditorView) => {
            clearTimeout(timer);
            timer = setTimeout(() => read(view), SETTLE_MS);
          };
          const watch = (view: EditorView, live: RoomDocs | null) => {
            if (live === watched) return;
            unwatch();
            watched = live;
            unwatch = live?.beforeImport(() => readSoon(view)) ?? (() => {});
          };
          return {
            update(view, previous) {
              const config = reviewChangesKey.getState(view.state)?.config ?? null;
              const turnedOn =
                config !== null &&
                (shownConfig === null ||
                  shownConfig.target !== config.target ||
                  shownConfig.reference !== config.reference);
              shownConfig = config;
              watch(view, config ? referenceOf(view.state, config) : null);
              if (!config) {
                clearTimeout(timer);
                timer = undefined;
                return;
              }
              if (turnedOn) {
                clearTimeout(timer);
                queueMicrotask(() => read(view));
                return;
              }
              if (view.state.doc !== previous.doc) readSoon(view);
            },
            destroy() {
              clearTimeout(timer);
              unwatch();
            },
          };
        },
      }),
    ];
  },
});
