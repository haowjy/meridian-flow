import { t } from "@lingui/core/macro";
import type { WordPart } from "@meridian/agent-edit/diff";
import { type RoomDocs, readDocument, type ShapeBlock } from "@meridian/document-model";
import {
  blockOf,
  blocksOf,
  inlineNodes,
  loroSyncKey,
  nodeOf,
  REMOTE_META,
} from "@meridian/loro-prosemirror";
import { nestNodes } from "@meridian/prosemirror-schema";
import { type Editor, Extension } from "@tiptap/core";
import { DOMSerializer, type Node, type Schema } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { AddMarkStep, RemoveMarkStep, ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { ReactRenderer } from "@tiptap/react";
import { PropertiesReviewView } from "@/components/properties/PropertiesReviewView";
import { nestingAttrs } from "../nesting";
import {
  allBlocks,
  blockText,
  draftDifferenceRows,
  fileDifferenceRows,
  type ReviewParagraph,
  type ReviewRow,
  reviewRows,
  sameRowList,
  takenBlockId,
  textHash,
  updateReviewRows,
} from "./review-rows";

export type ReviewVerdict = "apply" | "discard";

export type ReviewChangesConfig = {
  layout: "inline" | "side" | "count";
  against: "live" | "draft" | "file";
  target: string;
  reference: RoomDocs | null;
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
  };
  press: (verdict: ReviewVerdict, row: ReviewRow) => void;
  take: (row: ReviewRow) => void;
  focusRow: (id: string) => void;
  onRows: (rows: readonly ReviewRow[], caretRow?: string) => void;
};

type Reference = {
  blocks: ShapeBlock[];
  byId: ReadonlyMap<string, ShapeBlock>;
  nesting: Nesting;
};

type ReviewState = {
  reference: Reference | null;
  index: ReturnType<typeof reviewRows>["index"] | null;
  config: ReviewChangesConfig | null;
  rows: readonly ReviewRow[];
  decorations: DecorationSet;
};

type ReviewMeta = { config: ReviewChangesConfig | null } | { refresh: true };

export const reviewChangesKey = new PluginKey<ReviewState>("review-changes");
const inactive: ReviewState = {
  config: null,
  reference: null,
  index: null,
  rows: [],
  decorations: DecorationSet.empty,
};

export function caretReviewRow(view: EditorView): string | undefined {
  const { $head } = view.state.selection;
  if (!$head.depth || !view.hasFocus()) return;
  const block = view.nodeDOM($head.before());
  return block instanceof HTMLElement ? block.dataset.reviewRow : undefined;
}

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

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// A pure insertion or deletion can keep both ends of the word. A substitution
// (make → take) still reads as two whole words, draft first so typing stays put.
function inlineWords(words: readonly WordPart[]) {
  const result: WordPart[] = [];
  for (let i = 0; i < words.length; i++) {
    const old = words[i];
    const next = words[i + 1];
    if (old.kind !== "removed" || next?.kind !== "added") {
      result.push(old);
      continue;
    }
    i++;
    const a = Array.from(graphemes.segment(old.text), (g) => g.segment);
    const b = Array.from(graphemes.segment(next.text), (g) => g.segment);
    const limit = Math.min(a.length, b.length);
    let start = 0;
    while (start < limit && a[start] === b[start]) start++;
    let end = 0;
    while (start + end < limit && a.at(-1 - end) === b.at(-1 - end)) end++;
    if (start + end < limit) {
      result.push(next, old);
      continue;
    }
    if (start) result.push({ kind: "same", text: b.slice(0, start).join("") });
    const longer = a.length > b.length ? a : b;
    result.push({
      kind: longer === a ? "removed" : "added",
      text: longer.slice(start, longer.length - end).join(""),
    });
    if (end) result.push({ kind: "same", text: b.slice(-end).join("") });
  }
  return result;
}

function changedSpans(words: readonly WordPart[], kind: "added" | "removed"): [number, number][] {
  const spans: [number, number][] = [];
  let offset = 0;
  for (const part of words) {
    if (part.kind === kind) spans.push([offset, offset + part.text.length]);
    if (part.kind === kind || part.kind === "same") offset += part.text.length;
  }
  return spans;
}

type Nesting = ReadonlyMap<string, Record<string, string>>;

/** List and quote drawing for each reference block, read from its siblings as the editor does. */
function nestingOf(
  blocks: readonly ShapeBlock[],
  into = new Map<string, Record<string, string>>(),
) {
  const facts = nestNodes(
    blocks.map((block) => ({ type: { name: block.node }, attrs: block.attrs })),
  );
  facts.forEach((fact, index) => {
    const attrs = nestingAttrs(fact, facts[index + 1]);
    if (attrs) into.set(blocks[index].id, attrs);
  });
  for (const block of blocks) if (block.kind === "container") nestingOf(block.children, into);
  return into;
}

function wrapDomRemovedSpans(
  root: HTMLElement,
  spans: readonly (readonly [number, number])[],
): void {
  if (spans.length === 0) return;
  const texts: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) texts.push(text as Text);

  let cursor = 0;
  let spanIdx = 0;
  for (const textNode of texts) {
    const raw = textNode.data;
    const start = cursor;
    const end = cursor + raw.length;
    cursor = end;
    while (spanIdx < spans.length && spans[spanIdx][1] <= start) spanIdx++;
    if (spanIdx >= spans.length) break;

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
      textNode.replaceWith(...pieces);
    }
    spanIdx = i;
  }
}

const serializers = new WeakMap<Schema, DOMSerializer>();

function serializerFor(schema: Schema): DOMSerializer {
  let serializer = serializers.get(schema);
  if (!serializer) {
    serializer = DOMSerializer.fromSchema(schema);
    serializers.set(schema, serializer);
  }
  return serializer;
}

function serializeBlock(schema: Schema, node: Node, nesting: Nesting): HTMLElement {
  const element = serializerFor(schema).serializeNode(node) as HTMLElement;
  const id = node.attrs.id;
  // The draft column draws the same block ids; only the editable copy may carry them.
  element.removeAttribute("data-block-id");
  for (const inner of element.querySelectorAll("[data-block-id]"))
    inner.removeAttribute("data-block-id");
  const nest = typeof id === "string" ? nesting.get(id) : undefined;
  if (nest)
    for (const [name, value] of Object.entries(nest)) {
      if (name === "class") element.classList.add(...value.split(" "));
      else element.setAttribute(name, value);
    }
  return element;
}

function blockReference(
  schema: Schema,
  block: ShapeBlock,
  removed: boolean,
  labels: ReviewChangesConfig["labels"],
  nesting: Nesting,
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
  const serialized = serializeBlock(schema, nodeOf(schema, block), nesting);
  serialized.classList.add("meridian-review-ref");
  if (removed) serialized.classList.add("meridian-review-del-block");
  return serialized;
}

function referenceElement(
  schema: Schema,
  paragraph: ReviewParagraph,
  labels: ReviewChangesConfig["labels"],
  nesting: Nesting,
): HTMLElement {
  const live = paragraph.reference;
  if (!live) {
    const empty = document.createElement("p");
    empty.className = "meridian-review-ref";
    return empty;
  }
  if (live.kind !== "text")
    return blockReference(schema, live, paragraph.kind === "removed", labels, nesting);
  const element = serializeBlock(schema, nodeOf(schema, live), nesting);
  element.classList.add("meridian-review-ref");
  if (paragraph.kind === "removed") wrapDomRemovedSpans(element, [[0, blockText(live).length]]);
  else if (paragraph.kind === "edited")
    wrapDomRemovedSpans(element, changedSpans(paragraph.words, "removed"));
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
 * What a paragraph widget draws: its target, the reference's text, the words marked, the actions and
 * their labels. A widget whose key holds still is reused as it is, click handlers included, so
 * anything it draws must be in the key.
 */
function drawnKey(
  row: ReviewRow,
  paragraph: ReviewParagraph,
  config: ReviewChangesConfig,
  focused: boolean,
  nesting: Nesting,
): string {
  const parts = [
    config.layout,
    config.target,
    ...(row.members ?? []),
    String(focused),
    String(row.removed),
    String(config.canApply ?? true),
    String(config.canDiscard ?? true),
    ...Object.values(config.labels),
  ];
  parts.push(
    paragraph.id,
    paragraph.kind,
    paragraph.before ?? "",
    JSON.stringify(paragraph.reference),
    JSON.stringify(nesting.get(paragraph.id) ?? null),
  );
  for (const word of paragraph.words) parts.push(word.kind, word.text);
  return `${row.id}:${textHash(parts.join("\u0000")).toString(36)}`;
}

function hasPairActions(config: ReviewChangesConfig): boolean {
  if (config.against === "file") return false;
  if (config.against === "draft") return true;
  return config.canDiscard !== false || config.canApply !== false;
}

function buildPairElement(row: ReviewRow, config: ReviewChangesConfig): HTMLElement {
  const pair = document.createElement("span");
  pair.className = "meridian-review-pair";
  pair.contentEditable = "false";
  const button = (kind: string, label: string, act: () => void) => {
    const element = document.createElement("button");
    element.type = "button";
    element.className = `meridian-review-act meridian-review-${kind}`;
    element.setAttribute("aria-label", label);
    element.textContent = label;
    element.addEventListener("mousedown", (event) => event.preventDefault());
    element.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      act();
    });
    return element;
  };
  if (config.against === "draft") {
    pair.append(button("take", config.labels.take, () => config.take(row)));
    return pair;
  }
  const buttons = [
    ...(config.canDiscard === false
      ? []
      : [
          button("discard", row.removed ? config.labels.restore : config.labels.discard, () =>
            config.press("discard", row),
          ),
        ]),
    ...(config.canApply === false
      ? []
      : [button("apply", config.labels.apply, () => config.press("apply", row))]),
  ];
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
    config.focusRow(row.id);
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
  return (
    ref?.kind === "text" &&
    nodeOf(node.type.schema, { ...ref, id: node.attrs.id }).hasMarkup(node.type, node.attrs)
  );
}

function paragraphWidget(
  editor: Editor,
  schema: Schema,
  row: ReviewRow,
  paragraph: ReviewParagraph,
  config: ReviewChangesConfig,
  focused: boolean,
  first: boolean,
  doc: Node,
  positions: ReadonlyMap<string, number>,
  nesting: Nesting,
) {
  const frontmatter = isFrontmatterParagraph(paragraph, doc, positions);
  return (view: EditorView) => {
    const wrap = cellOf(row, config, focused, view);
    if (paragraph.kind === "removed") wrap.classList.add("meridian-review-removed");
    if (frontmatter) {
      appendRemovedProperties(wrap, editor, paragraph);
    } else if (textUnchanged(paragraph)) {
      wrap.append(noteElement(paragraph, config));
    } else if (paragraph.kind !== "added") {
      wrap.append(referenceElement(schema, paragraph, config.labels, nesting));
    }
    if (first && hasPairActions(config)) wrap.prepend(buildPairElement(row, config));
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
  nesting: Nesting,
) {
  const frontmatter = isFrontmatterParagraph(paragraph, doc, positions);
  return (view: EditorView) => {
    const cell = cellOf(row, config, focused, view);
    if (paragraph.kind === "removed") cell.classList.add("meridian-review-removed");
    if (paragraph.kind === "added") cell.classList.add("meridian-review-is-empty");
    if (frontmatter) {
      if (paragraph.kind === "removed") appendRemovedProperties(cell, editor, paragraph);
      else cell.append(emptyCell());
    } else {
      cell.append(
        paragraph.kind === "added"
          ? emptyCell()
          : referenceElement(schema, paragraph, config.labels, nesting),
      );
      if (textUnchanged(paragraph)) cell.append(noteElement(paragraph, config));
    }
    if (first && hasPairActions(config)) cell.prepend(buildPairElement(row, config));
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

function sideReference(
  schema: Schema,
  liveBlock: ShapeBlock | undefined,
  node: Node,
  nesting: Nesting,
) {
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
    wrap.append(serializeBlock(schema, liveBlock ? nodeOf(schema, liveBlock) : node, nesting));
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
  reference: Reference,
  touched?: ReadonlyMap<string, number>,
): Decoration[] {
  const doc = state.doc;
  const schema = state.schema;
  const side = config.layout === "side";
  const positions = touched ?? blockPositions(doc);
  const decorations: Decoration[] = [];
  const rowed = new Set<string>();
  const { nesting, byId: liveBlocks } = reference;
  let order = -10_000;

  for (const row of rows) {
    if (config.hidden.has(row.id)) continue;
    const focused = row.id === config.focus;
    const tone = focused ? " is-focused" : "";

    row.paragraphs.forEach((paragraph, index) => {
      if (touched && !touched.has(paragraph.id)) return;
      const first = index === 0;
      const key = `review:${first}:${drawnKey(row, paragraph, config, focused, nesting)}`;
      const blockId = paragraph.id;
      const inlinePara = !side && canRenderInlineParagraph(paragraph, doc, positions);
      if (side) {
        const before = paragraph.before === null ? undefined : positions.get(paragraph.before);
        const at = before ?? doc.content.size;
        const removed = paragraph.kind === "removed";
        const cell = sideCell(
          editor,
          schema,
          row,
          paragraph,
          config,
          focused,
          first,
          doc,
          positions,
          nesting,
        );
        decorations.push(
          Decoration.widget(at, cell, {
            side: removed ? order++ : -1,
            key,
            blockId,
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
              first,
              doc,
              positions,
              nesting,
            ),
            {
              side: paragraph.kind === "removed" ? order++ : -1,
              key,
              blockId,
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
      decorations.push(
        Decoration.node(
          pos,
          pos + node.nodeSize,
          {
            class: `meridian-review-draft${addedBlock}${tone}`,
            "data-review-row": row.id,
          },
          { blockId },
        ),
      );
      if (inlinePara && first && hasPairActions(config)) {
        decorations.push(
          Decoration.widget(
            pos,
            () => {
              const anchor = document.createElement("div");
              anchor.className = "meridian-review-anchor";
              anchor.append(buildPairElement(row, config));
              return anchor;
            },
            {
              side: -1,
              key,
              blockId,
              ...reviewCellEvents,
            },
          ),
        );
      }
      if (!node.isTextblock || node.type.name === "frontmatter") return;
      if (paragraph.kind === "added") return;
      const atOffset = createTextMapper(node, pos);
      const words = inlinePara ? inlineWords(paragraph.words) : paragraph.words;
      const spans = changedSpans(words, "added");
      for (const [from, to] of textRanges(atOffset, spans))
        decorations.push(
          Decoration.inline(from, to, { class: `meridian-review-ins${tone}` }, { blockId }),
        );

      if (inlinePara && paragraph.kind === "edited") {
        let offset = 0;
        let anchor = 0;
        for (const part of words) {
          if (part.kind !== "removed") {
            // Decorate just one grapheme: ProseMirror splits longer ranges at
            // mark boundaries, which would repeat the generated text.
            const last = graphemes.segment(part.text).containing(part.text.length - 1);
            anchor = offset + (last?.index ?? 0);
            offset += part.text.length;
            continue;
          }
          if (!offset) {
            decorations.push(
              Decoration.node(
                pos,
                pos + node.nodeSize,
                { [node.content.size ? "data-review-before" : "data-review-after"]: part.text },
                { blockId },
              ),
            );
            continue;
          }
          decorations.push(
            Decoration.inline(
              atOffset(anchor, "start"),
              atOffset(offset, "end"),
              { "data-review-after": part.text },
              { blockId },
            ),
          );
        }
      }
    });
  }

  if (side) {
    const unchanged = (node: Node, offset: number) => {
      const id = node.attrs.id;
      if (typeof id === "string" && rowed.has(id)) return;
      const liveBlock = typeof id === "string" ? liveBlocks.get(id) : undefined;
      const drawn = JSON.stringify([
        liveBlock ?? node.toJSON(),
        typeof id === "string" ? (nesting.get(id) ?? null) : null,
      ]);
      decorations.push(
        Decoration.widget(offset, sideReference(schema, liveBlock, node, nesting), {
          side: -1,
          blockId: id,
          key: `same:${id}:${node.type.name}:${textHash(drawn).toString(36)}`,
          ignoreSelection: true,
        }),
      );
    };
    if (touched) {
      for (const offset of touched.values()) {
        const node = doc.nodeAt(offset);
        if (node && doc.resolve(offset).depth === 0) unchanged(node, offset);
      }
    } else doc.forEach(unchanged);
  }
  return decorations;
}

function referenceOf(state: EditorState, config: ReviewChangesConfig): RoomDocs | null {
  if (config.against !== "live") return config.reference;
  return loroSyncKey.getState(state)?.docs?.live ?? null;
}

function readReference(docs: RoomDocs): Reference {
  const blocks = readDocument(docs);
  return { blocks, byId: allBlocks(blocks), nesting: nestingOf(blocks) };
}

function rebuild(
  editor: Editor,
  state: EditorState,
  config: ReviewChangesConfig,
  reference: Reference | null,
): ReviewState {
  const docs = loroSyncKey.getState(state)?.docs;
  if (!docs?.live || !reference) return { ...inactive, config };
  const fork = blocksOf(state.doc);
  const { rows, index } =
    config.against === "live"
      ? reviewRows(docs, reference.byId, fork)
      : {
          index: null,
          rows:
            config.against === "draft"
              ? draftDifferenceRows(reference.blocks, fork, {
                  own: config.draftId,
                  other: config.target,
                })
              : fileDifferenceRows(reference.blocks, fork),
        };
  const decorations = isVisibleReview(config)
    ? DecorationSet.create(state.doc, buildDecorations(editor, state, config, rows, reference))
    : DecorationSet.empty;
  return { config, reference, index, rows, decorations };
}

function textEdits(tr: Transaction) {
  // A drop links the moved text's blocks in `d.pieces`, which regroups rows.
  if (tr.getMeta("uiEvent") === "drop" || tr.getMeta(loroSyncKey) === REMOTE_META) return null;
  const touched = new Map<string, number>();
  for (const [i, step] of tr.steps.entries()) {
    if (step instanceof ReplaceStep) {
      if (step.slice.openStart || step.slice.openEnd || step.slice.content.firstChild?.isBlock)
        return null;
    } else if (!(step instanceof AddMarkStep || step instanceof RemoveMarkStep)) return null;
    const from = tr.docs[i].resolve(step.from);
    if (!from.parent.isTextblock || !from.sameParent(tr.docs[i].resolve(step.to))) return null;
    touched.set(from.parent.attrs.id, tr.mapping.slice(i).map(from.before()));
  }
  return touched;
}

function sameTarget(a: ReviewChangesConfig | null | undefined, b: ReviewChangesConfig) {
  return a?.target === b.target && a.reference === b.reference && a.against === b.against;
}

function updateReview(
  editor: Editor,
  tr: Transaction,
  prior: ReviewState,
  old: EditorState,
  next: EditorState,
  imported: Reference | null,
): ReviewState {
  const meta = tr.getMeta(reviewChangesKey) as ReviewMeta | undefined;
  if (!meta && !tr.docChanged) return prior;
  const config = meta && "config" in meta ? meta.config : prior.config;
  if (!config) return inactive;
  const { reference, index } = prior;
  if (!reference || reference === imported || !sameTarget(prior.config, config)) {
    const docs = referenceOf(next, config);
    return rebuild(editor, next, config, docs && readReference(docs));
  }
  // A write into a block the editor keeps restores removed blocks in the fork, not in ProseMirror.
  if (meta || !index || loroSyncKey.getState(old)?.kept.size)
    return rebuild(editor, next, config, reference);
  const touched = textEdits(tr);
  if (!touched) return rebuild(editor, next, config, reference);
  const blocks: ShapeBlock[] = [];
  let decorations = prior.decorations.map(tr.mapping, next.doc);
  for (const [id, pos] of touched) {
    const node = next.doc.nodeAt(pos);
    if (!node || node.attrs.id !== id) return rebuild(editor, next, config, reference);
    blocks.push(blockOf(node));
    decorations = decorations.remove(
      decorations.find(pos, pos + node.nodeSize, (spec) => spec.blockId === id),
    );
  }
  const rows = updateReviewRows(prior.rows, index, reference.byId, blocks);
  if (!rows) return rebuild(editor, next, config, reference);
  if (!isVisibleReview(config)) return { ...prior, rows };
  decorations = decorations.add(
    next.doc,
    buildDecorations(editor, next, config, rows, reference, touched),
  );
  return { ...prior, rows, decorations };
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
    let imported: Reference | null = null;
    return [
      new Plugin<ReviewState>({
        key: reviewChangesKey,
        state: {
          init: () => inactive,
          apply(tr, prior, old, next) {
            return updateReview(editor, tr, prior, old, next, imported);
          },
        },
        props: {
          decorations: (state) => reviewChangesKey.getState(state)?.decorations,
          attributes: (state): Record<string, string> => {
            const config = reviewChangesKey.getState(state)?.config;
            return isVisibleReview(config)
              ? { class: `meridian-review meridian-review-${config.layout}` }
              : {};
          },
          handleDOMEvents: {
            mousedown(view, event) {
              const target = event.target;
              if (!(target instanceof Element) || target.closest("button")) return false;
              const id = target.closest<HTMLElement>("[data-review-row]")?.dataset.reviewRow;
              const config = reviewChangesKey.getState(view.state)?.config;
              if (id && config && config.focus !== id) config.focusRow(id);
              return false;
            },
          },
        },
        view: () => {
          let watched: RoomDocs | null = null;
          let unwatch = () => {};
          return {
            update(view, previous) {
              const state = reviewChangesKey.getState(view.state);
              if (state?.reference !== imported) imported = null;
              const config = state?.config;
              const reference = config ? referenceOf(view.state, config) : null;
              if (reference !== watched) {
                unwatch();
                watched = reference;
                unwatch =
                  reference?.beforeImport(() => {
                    // Forwarding can dispatch a draft edit during the import, or none at all.
                    const snapshot = reviewChangesKey.getState(view.state)?.reference;
                    if (!snapshot || snapshot === imported) return;
                    imported = snapshot;
                    queueMicrotask(() => {
                      if (
                        view.isDestroyed ||
                        watched !== reference ||
                        reviewChangesKey.getState(view.state)?.reference !== snapshot
                      )
                        return;
                      view.dispatch(
                        view.state.tr
                          .setMeta(reviewChangesKey, { refresh: true } satisfies ReviewMeta)
                          .setMeta("addToHistory", false),
                      );
                    });
                  }) ?? (() => {});
              }
              if (!state || !config) return;
              const prior = reviewChangesKey.getState(previous);
              const rowsChanged =
                !prior || !sameTarget(prior.config, config) || !sameRowList(prior.rows, state.rows);
              const { selection, doc } = view.state;
              // A stepper click changes the config, not the selection. Leave its destination alone.
              const caretRow =
                isVisibleReview(config) &&
                (rowsChanged || doc !== previous.doc || !selection.eq(previous.selection))
                  ? caretReviewRow(view)
                  : undefined;
              if (rowsChanged) config.onRows(state.rows, caretRow);
              else if (caretRow && caretRow !== config.focus) config.focusRow(caretRow);
            },
            destroy() {
              imported = null;
              watched = null;
              unwatch();
            },
          };
        },
      }),
    ];
  },
});
