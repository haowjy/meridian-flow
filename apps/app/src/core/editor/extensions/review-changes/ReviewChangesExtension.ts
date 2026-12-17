import { t } from "@lingui/core/macro";
import type { WordPart } from "@meridian/agent-edit/diff";
import { type RoomDocs, readDocument, type ShapeBlock } from "@meridian/document-model";
import { blockOf, blocksOf, loroSyncKey, nodeOf } from "@meridian/loro-prosemirror";
import { nestNodes } from "@meridian/prosemirror-schema";
import { type Editor, Extension } from "@tiptap/core";
import { DOMSerializer, type Node, type ResolvedPos, type Schema } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { ReactRenderer } from "@tiptap/react";
import { PropertiesReviewView } from "@/components/properties/PropertiesReviewView";
import { FrontmatterReferenceView } from "../FrontmatterNodeView";
import { nestingAttrs } from "../nesting";
import {
  allBlocks,
  blockText,
  type ReviewParagraph,
  type ReviewRow,
  reviewRows,
  sameRowList,
  textHash,
  textReviewRows,
  updateReviewRows,
} from "./review-rows";
import { matchBase } from "./text-base";

export type ReviewVerdict = "apply" | "discard";

/** What the document is compared with: its room's Live copy (a draft review), or a text with no
 * shared history, parsed by `parseBase`. */
export type ReviewBase = { kind: "live" } | { kind: "text"; blocks: readonly ShapeBlock[] };
export const LIVE_BASE: ReviewBase = { kind: "live" };

export type ReviewChangesConfig = {
  base: ReviewBase;
  layout: "inline" | "side" | "count";
  focus: string | null;
  hidden: ReadonlySet<string>;
  canApply?: boolean;
  canDiscard?: boolean;
  press: (verdict: ReviewVerdict, row: ReviewRow) => void;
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

function blockReference(schema: Schema, block: ShapeBlock, removed: boolean, nesting: Nesting) {
  if (block.node === "horizontal_rule") {
    const rule = document.createElement("hr");
    rule.className = `meridian-review-ref${removed ? " meridian-review-del" : ""}`;
    return rule;
  }
  if (block.node === "figure") {
    const element = document.createElement("p");
    element.className = "meridian-review-ref";
    const text = String(block.attrs.caption || block.attrs.alt || "") || t`Image`;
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
  nesting: Nesting,
): HTMLElement {
  const live = paragraph.reference;
  if (!live) {
    const empty = document.createElement("p");
    empty.className = "meridian-review-ref";
    return empty;
  }
  if (live.kind !== "text")
    return blockReference(schema, live, paragraph.kind === "removed", nesting);
  const element = serializeBlock(schema, nodeOf(schema, live), nesting);
  element.classList.add("meridian-review-ref");
  if (paragraph.kind === "removed") wrapDomRemovedSpans(element, [[0, blockText(live).length]]);
  else if (paragraph.kind === "edited")
    wrapDomRemovedSpans(element, changedSpans(paragraph.words, "removed"));
  return element;
}

function noteElement(paragraph: ReviewParagraph): HTMLElement {
  const note = document.createElement("p");
  note.className = "meridian-review-ref meridian-review-note";
  const tag = document.createElement("span");
  tag.className = "meridian-review-tag";
  tag.textContent =
    paragraph.kind === "moved" ? t`Moved` : paragraph.kind === "commented" ? t`Comment` : t`Style`;
  note.append(tag);
  return note;
}

const textUnchanged = (paragraph: ReviewParagraph) =>
  paragraph.kind === "moved" || paragraph.kind === "restyled" || paragraph.kind === "commented";

function drawnKey(
  row: ReviewRow,
  paragraph: ReviewParagraph,
  config: ReviewChangesConfig,
  focused: boolean,
  first: boolean,
  nesting: Nesting,
): string {
  const parts = [
    config.layout,
    String(first),
    String(focused),
    String(row.removed),
    String(config.canApply ?? true),
    String(config.canDiscard ?? true),
    paragraph.id,
    paragraph.kind,
    paragraph.before ?? "",
    JSON.stringify(paragraph.reference),
    JSON.stringify(nesting.get(paragraph.id) ?? null),
  ];
  for (const word of paragraph.words) parts.push(word.kind, word.text);
  return `${row.id}:${textHash(parts.join("\u0000")).toString(36)}`;
}

function hasPairActions(config: ReviewChangesConfig): boolean {
  return config.canDiscard !== false || config.canApply !== false;
}

function buildPairElement(row: ReviewRow, config: ReviewChangesConfig): HTMLElement {
  const pair = document.createElement("span");
  pair.className = "meridian-review-pair";
  pair.contentEditable = "false";
  pair.dataset.reviewRow = row.id;
  const button = (kind: ReviewVerdict, label: string) => {
    const element = document.createElement("button");
    element.type = "button";
    element.className = `meridian-review-act meridian-review-${kind}`;
    element.dataset.reviewAction = kind;
    element.setAttribute("aria-label", label);
    element.textContent = label;
    return element;
  };
  if (config.canDiscard !== false)
    pair.append(button("discard", row.removed ? t`Restore` : t`Discard`));
  if (config.canApply !== false) pair.append(button("apply", t`Apply`));
  return pair;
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

const mountedPropertiesViews = new WeakMap<globalThis.Node, ReactRenderer[]>();

function registerPropertiesView(container: HTMLElement, renderer: ReactRenderer) {
  const mounted = mountedPropertiesViews.get(container) ?? [];
  mounted.push(renderer);
  mountedPropertiesViews.set(container, mounted);
  container.append(renderer.element);
}

function appendRemovedProperties(cell: HTMLElement, editor: Editor, paragraph: ReviewParagraph) {
  const reference = paragraph.reference;
  if (paragraph.kind !== "removed" || reference?.kind !== "text") return;
  registerPropertiesView(
    cell,
    new ReactRenderer(PropertiesReviewView, {
      editor,
      props: { beforeText: blockText(reference), afterText: null },
      className: "meridian-review-ref",
    }),
  );
}

function appendReferenceProperties(container: HTMLElement, editor: Editor, node: Node) {
  registerPropertiesView(
    container,
    new ReactRenderer(FrontmatterReferenceView, {
      editor,
      props: { editor, node },
      className: "meridian-review-ref",
    }),
  );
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

function referenceCell(
  editor: Editor,
  schema: Schema,
  row: ReviewRow,
  paragraph: ReviewParagraph,
  config: ReviewChangesConfig,
  focused: boolean,
  first: boolean,
  frontmatter: boolean,
  side: boolean,
  nesting: Nesting,
) {
  return () => {
    const cell = document.createElement("div");
    cell.className = `meridian-review-chg${focused ? " is-focused" : ""}`;
    cell.contentEditable = "false";
    cell.dataset.reviewRow = row.id;
    if (paragraph.kind === "removed") cell.classList.add("meridian-review-removed");
    if (side && paragraph.kind === "added") cell.classList.add("meridian-review-is-empty");
    if (frontmatter) {
      if (paragraph.kind === "removed") appendRemovedProperties(cell, editor, paragraph);
      else if (side && paragraph.reference?.kind === "text")
        appendReferenceProperties(cell, editor, nodeOf(schema, paragraph.reference));
      else if (side) cell.append(emptyCell());
    } else if (side) {
      cell.append(
        paragraph.kind === "added" ? emptyCell() : referenceElement(schema, paragraph, nesting),
      );
      if (textUnchanged(paragraph)) cell.append(noteElement(paragraph));
    } else if (textUnchanged(paragraph)) {
      cell.append(noteElement(paragraph));
    } else if (paragraph.kind !== "added") {
      cell.append(referenceElement(schema, paragraph, nesting));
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
  editor: Editor,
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
      appendReferenceProperties(wrap, editor, liveBlock ? nodeOf(schema, liveBlock) : node);
      return wrap;
    }
    wrap.append(serializeBlock(schema, liveBlock ? nodeOf(schema, liveBlock) : node, nesting));
    return wrap;
  };
}

const reviewCellEvents = {
  destroy(dom: globalThis.Node) {
    for (const renderer of mountedPropertiesViews.get(dom) ?? []) renderer.destroy();
    mountedPropertiesViews.delete(dom);
  },
  ignoreSelection: true,
  stopEvent: (event: Event) => {
    if (!(event.target instanceof Element)) return false;
    if (event.target.closest("[data-frontmatter-block]")) return true;
    return (
      event.type !== "mousedown" &&
      event.type !== "click" &&
      event.target.closest("button") !== null
    );
  },
};

function hasInlineCell(
  paragraph: ReviewParagraph,
  frontmatter: boolean,
  inlinePara: boolean,
): boolean {
  return !inlinePara && (frontmatter ? paragraph.kind === "removed" : paragraph.kind !== "added");
}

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
      const blockId = paragraph.id;
      const frontmatter = isFrontmatterParagraph(paragraph, doc, positions);
      const inlinePara = !side && canRenderInlineParagraph(paragraph, doc, positions);
      const inlineCell = !side && hasInlineCell(paragraph, frontmatter, inlinePara);
      if (side || inlineCell) {
        const key = `review:${drawnKey(row, paragraph, config, focused, first, nesting)}`;
        const before =
          side || paragraph.kind === "removed"
            ? paragraph.before === null
              ? undefined
              : positions.get(paragraph.before)
            : positions.get(paragraph.id);
        const at =
          before ??
          (!side && row.anchor ? positions.get(row.anchor) : undefined) ??
          doc.content.size;
        const removed = paragraph.kind === "removed";
        const cell = referenceCell(
          editor,
          schema,
          row,
          paragraph,
          config,
          focused,
          first,
          frontmatter,
          side,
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
        if (side && removed)
          decorations.push(
            Decoration.widget(at, draftHole, {
              side: order++,
              key: `hole:${paragraph.id}`,
              ignoreSelection: true,
            }),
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
      if (!side && !inlineCell && first && hasPairActions(config)) {
        const pairKey = `pair:${row.id}:${row.removed}:${config.canDiscard !== false}:${config.canApply !== false}`;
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
              key: pairKey,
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
      // Marks split an added run into several elements; only its first and last letters round.
      const draft = words.map((part) => (part.kind === "removed" ? "" : part.text)).join("");
      for (const [from, to] of spans) {
        const run = draft.slice(from, to);
        if (!run) continue;
        const first = graphemes.segment(run).containing(0)?.segment.length ?? 1;
        const last = graphemes.segment(run).containing(run.length - 1)?.index ?? run.length - 1;
        const edges: [number, number, string][] = [
          [from, from + first, "meridian-review-ins-start"],
          [from + last, to, "meridian-review-ins-end"],
        ];
        for (const [start, end, edge] of edges)
          for (const [a, b] of textRanges(atOffset, [[start, end]]))
            decorations.push(Decoration.inline(a, b, { class: edge }, { blockId }));
      }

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
            // On the first grapheme, not the block: list markers own the block's ::before.
            const lead = words.find((each) => each.kind !== "removed" && each.text)?.text;
            const first = lead && graphemes.segment(lead).containing(0)?.segment.length;
            decorations.push(
              first
                ? Decoration.inline(
                    atOffset(0, "start"),
                    atOffset(first, "end"),
                    { "data-review-before": part.text },
                    { blockId },
                  )
                : Decoration.node(
                    pos,
                    pos + node.nodeSize,
                    { "data-review-after": part.text },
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
        Decoration.widget(offset, sideReference(editor, schema, liveBlock, node, nesting), {
          side: -1,
          blockId: id,
          key: `same:${id}:${node.type.name}:${textHash(drawn).toString(36)}`,
          ...(node.type.name === "frontmatter" ? reviewCellEvents : { ignoreSelection: true }),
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

function liveOf(state: EditorState): RoomDocs | null {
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
  live: Reference | null,
): ReviewState {
  if ("__flowBench" in globalThis) performance.mark("review:rebuild");
  const current = blocksOf(state.doc);
  let reference: Reference;
  let built: ReturnType<typeof reviewRows>;
  if (config.base.kind === "text") {
    // Typing can split, join or retype blocks; pairing again keeps an edit from reading as a removal.
    const blocks = matchBase(config.base.blocks, current);
    reference = { blocks, byId: allBlocks(blocks), nesting: nestingOf(blocks) };
    built = textReviewRows(blocks, current);
  } else {
    const docs = loroSyncKey.getState(state)?.docs;
    if (!docs?.live || !live) return { ...inactive, config };
    reference = live;
    built = reviewRows(docs, reference.byId, current);
  }
  const { rows, index } = built;
  const decorations = isVisibleReview(config)
    ? DecorationSet.create(state.doc, buildDecorations(editor, state, config, rows, reference))
    : DecorationSet.empty;
  return { config, reference, index, rows, decorations };
}

function positionsOf(
  doc: Node,
  ids: readonly string[],
  $head: ResolvedPos,
): Map<string, number> | null {
  if (ids.length === 1 && $head.depth > 0 && $head.parent.attrs.id === ids[0]) {
    return new Map([[ids[0], $head.before()]]);
  }
  const wanted = new Set(ids);
  const found = new Map<string, number>();
  doc.descendants((node, pos) => {
    if (found.size === wanted.size) return false;
    const id = node.attrs.id;
    if (typeof id === "string" && wanted.has(id)) found.set(id, pos);
    return !node.isTextblock;
  });
  return found.size === wanted.size ? found : null;
}

function updateReview(
  editor: Editor,
  tr: Transaction,
  prior: ReviewState,
  next: EditorState,
  imported: Reference | null,
): ReviewState {
  const meta = tr.getMeta(reviewChangesKey) as ReviewMeta | undefined;
  if (!meta && !tr.docChanged) return prior;
  const config = meta && "config" in meta ? meta.config : prior.config;
  if (!config) return inactive;
  const { reference, index } = prior;
  if (
    !reference ||
    !index ||
    reference === imported ||
    (meta && "refresh" in meta) ||
    config.base !== prior.config?.base
  ) {
    const docs = config.base.kind === "live" ? liveOf(next) : null;
    return rebuild(editor, next, config, docs && readReference(docs));
  }
  if (!tr.docChanged) {
    const decorations = isVisibleReview(config)
      ? DecorationSet.create(
          next.doc,
          buildDecorations(editor, next, config, prior.rows, reference),
        )
      : DecorationSet.empty;
    return { ...prior, config, decorations };
  }
  const written = loroSyncKey.getState(next)?.writtenTextBlocks;
  if (!written) return rebuild(editor, next, config, reference);
  const touched = positionsOf(next.doc, written, next.selection.$head);
  if (!touched) return rebuild(editor, next, config, reference);
  const blocks: ShapeBlock[] = [];
  for (const [id, pos] of touched) {
    const node = next.doc.nodeAt(pos);
    if (!node || node.attrs.id !== id) return rebuild(editor, next, config, reference);
    blocks.push(blockOf(node));
  }
  const rows = updateReviewRows(prior.rows, index, reference.byId, blocks);
  if (!rows) return rebuild(editor, next, config, reference);
  if ("__flowBench" in globalThis)
    performance.mark(written.length === 1 ? "review:paragraph" : "review:incremental");
  if (!isVisibleReview(config)) return { ...prior, config, rows };
  let decorations = prior.decorations.map(tr.mapping, next.doc);
  for (const [id, pos] of touched) {
    const node = next.doc.nodeAt(pos);
    if (node) {
      decorations = decorations.remove(
        decorations.find(pos, pos + node.nodeSize, (spec) => spec.blockId === id),
      );
    }
  }
  decorations = decorations.add(
    next.doc,
    buildDecorations(editor, next, config, rows, reference, touched),
  );
  return { ...prior, config, rows, decorations };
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
          apply(tr, prior, _old, next) {
            return updateReview(editor, tr, prior, next, imported);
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
              if (!(target instanceof Element)) return false;
              if (target.closest("[data-review-action]")) {
                event.preventDefault();
                return true;
              }
              if (target.closest("button")) return false;
              const cell = target.closest<HTMLElement>("[data-review-row]");
              const id = cell?.dataset.reviewRow;
              const config = reviewChangesKey.getState(view.state)?.config;
              if (id && config && config.focus !== id) config.focusRow(id);
              if (cell?.classList.contains("meridian-review-chg")) {
                event.preventDefault();
                view.focus();
                return true;
              }
              return false;
            },
            click(view, event) {
              const target = event.target;
              if (!(target instanceof Element)) return false;
              const button = target.closest<HTMLElement>("[data-review-action]");
              if (!button) return false;
              event.preventDefault();
              event.stopPropagation();
              const verdict = button.dataset.reviewAction as ReviewVerdict | undefined;
              const rowId = button.closest<HTMLElement>("[data-review-row]")?.dataset.reviewRow;
              const state = reviewChangesKey.getState(view.state);
              if (!verdict || !rowId || !state?.config) return true;
              const row = state.rows.find((each) => each.id === rowId);
              if (row) state.config.press(verdict, row);
              return true;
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
              const reference = config?.base.kind === "live" ? liveOf(view.state) : null;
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
              const rowsChanged = !prior?.config || !sameRowList(prior.rows, state.rows);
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
