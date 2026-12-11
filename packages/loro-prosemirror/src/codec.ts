import {
  type BlockId,
  COMMENT_MARK,
  COMMENT_STYLE_PREFIX,
  type DocKey,
  type InlineItem,
  type Marks,
  markNameOf,
  type NodeRule,
  type RoomDocs,
  readDocument,
  type ShapeBlock,
  type ShapeSchema,
  type StyleExpand,
  storedAttrs,
  type WriteOptions,
  writeDocument,
} from "@meridian/document-model";
import { Fragment, Mark, type Node, type Schema } from "prosemirror-model";

const shapes = new WeakMap<Schema, ShapeSchema>();

export function shapeSchemaOf(schema: Schema): ShapeSchema {
  const cached = shapes.get(schema);
  if (cached) return cached;
  const rules = new Map<string, NodeRule>();
  const paragraph = schema.nodes.paragraph;
  for (const [name, type] of Object.entries(schema.nodes)) {
    const required = !type.isLeaf && !type.contentMatch.validEnd;
    rules.set(name, {
      textblock: type.isTextblock,
      required,
      fillable:
        required && paragraph !== undefined && type.contentMatch.matchType(paragraph) !== null,
      needsParagraphAfter: (child) => {
        if (!paragraph || !schema.nodes[child]) return false;
        const next = type.contentMatch.matchType(schema.nodes[child]);
        return next !== null && !next.validEnd && next.matchType(paragraph)?.validEnd === true;
      },
      accepts: (child) =>
        schema.nodes[child] !== undefined &&
        type.contentMatch.matchType(schema.nodes[child]) !== null,
      allowsMark: (mark) =>
        schema.marks[mark] !== undefined && type.allowsMarkType(schema.marks[mark]),
      allowsInline: (node) =>
        schema.nodes[node]?.isInline === true &&
        type.contentMatch.matchType(schema.nodes[node]) !== null,
    });
  }
  const styles: Record<string, { expand: StyleExpand }> = {};
  for (const [name, type] of Object.entries(schema.marks)) {
    if (name !== COMMENT_MARK)
      styles[name] = { expand: type.spec.inclusive === false ? "none" : "after" };
  }
  const shape: ShapeSchema = {
    node: (name) => rules.get(name),
    root: schema.topNodeType.name,
    styles,
  };
  shapes.set(schema, shape);
  return shape;
}

export function storedMark(mark: Mark): [string, unknown] {
  if (mark.type.name === COMMENT_MARK && mark.attrs.id != null)
    return [`${COMMENT_STYLE_PREFIX}${String(mark.attrs.id)}`, true];
  return [mark.type.name, mark.attrs];
}

export function storedMarks(marks: readonly Mark[]): Marks {
  return Object.fromEntries(marks.map(storedMark));
}

/**
 * The marks stored styles stand for, in rank order and, within one rank (two comments), by key:
 * Loro returns styles in no particular order, and every peer must build the same marks.
 */
export function marksOf(schema: Schema, marks: Marks): readonly Mark[] {
  const out: Mark[] = [];
  for (const [key, value] of Object.entries(marks).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const name = markNameOf(key);
    const type = schema.marks[name];
    if (!type) continue;
    if (name === COMMENT_MARK && key.startsWith(COMMENT_STYLE_PREFIX))
      out.push(type.create({ id: key.slice(COMMENT_STYLE_PREFIX.length) }));
    else
      out.push(
        type.create(
          value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null,
        ),
      );
  }
  return Mark.setFrom(out);
}

export function inlineOf(node: Node | Fragment): InlineItem[] {
  const out: InlineItem[] = [];
  node.forEach((child) => {
    if (child.isText)
      out.push({ kind: "text", text: child.text ?? "", marks: storedMarks(child.marks) });
    else
      out.push({
        kind: "inline",
        node: child.type.name,
        attrs: storedAttrs(child.attrs),
        marks: storedMarks(child.marks),
      });
  });
  return out;
}

const blockOfNode = new WeakMap<Node, ShapeBlock>();
const nodeOfBlock = new WeakMap<ShapeBlock, Node>();

export function blocksOf(doc: Node): ShapeBlock[] {
  const blocks: ShapeBlock[] = [];
  doc.forEach((node) => {
    blocks.push(blockOf(node));
  });
  return blocks;
}

export function blockOf(node: Node): ShapeBlock {
  const known = blockOfNode.get(node);
  if (known) return known;
  const id = node.attrs.id;
  if (typeof id !== "string" || id.length === 0)
    throw new Error(`a ${node.type.name} block has no id`);
  const attrs = storedAttrs(node.attrs);
  let block: ShapeBlock;
  if (node.isTextblock) {
    block = { kind: "text", id, node: node.type.name, attrs, inline: inlineOf(node) };
  } else {
    const children: ShapeBlock[] = [];
    node.forEach((child) => {
      children.push(blockOf(child));
    });
    block = { kind: "container", id, node: node.type.name, attrs, children };
  }
  pair(node, block);
  return block;
}

function pair(node: Node, block: ShapeBlock) {
  blockOfNode.set(node, block);
  nodeOfBlock.set(block, node);
}

export function docOf(schema: Schema, blocks: readonly ShapeBlock[]): Node {
  return schema.topNodeType.create(
    null,
    blocks.map((block) => nodeOf(schema, block)),
  );
}

export function nodeOf(schema: Schema, block: ShapeBlock): Node {
  const known = nodeOfBlock.get(block);
  if (known?.type.schema === schema) return known;
  const type = schema.nodes[block.node];
  const attrs = { ...block.attrs, id: block.id };
  const node =
    block.kind === "container"
      ? type.create(
          attrs,
          block.children.map((child) => nodeOf(schema, child)),
        )
      : type.create(attrs, inlineNodes(schema, block.inline));
  pair(node, block);
  return node;
}

export function inlineNodes(schema: Schema, items: readonly InlineItem[]): Fragment {
  const nodes: Node[] = [];
  for (const item of items) {
    const marks = marksOf(schema, item.marks);
    if (item.kind === "text") {
      if (item.text.length > 0) nodes.push(schema.text(item.text, marks));
    } else nodes.push(schema.nodes[item.node].create(item.attrs, null, marks));
  }
  return Fragment.fromArray(nodes);
}

export interface ProseMirrorSince {
  doc: Node;
  changed: ReadonlySet<DocKey>;
}

// Reserved in each room; a new code file has the same text key on every copy,
// even before the creator's first batch arrives.
const CODE_BLOCK_ID = "code";
const UNSTORED_CODE_BLOCK_ID = "code/empty";

export const isUnstoredCodeBlock = (node: Node) => node.attrs.id === UNSTORED_CODE_BLOCK_ID;
export const storedCodeBlockId = (node: Node): BlockId =>
  isUnstoredCodeBlock(node) ? CODE_BLOCK_ID : (node.attrs.id as BlockId);

export function isCodeSchema(schema: Schema): boolean {
  return schema.topNodeType.spec.content === "code_block";
}

export function readCodeBlock(
  docs: RoomDocs,
  schema: Schema,
  since?: ProseMirrorSince,
): Node | undefined {
  const block = readCodeShape(docs, since);
  return block && nodeOf(schema, block);
}

export function readCodeShape(docs: RoomDocs, since?: ProseMirrorSince) {
  const blocks = readDocument(
    docs,
    since && {
      blocks:
        since.doc.firstChild && isUnstoredCodeBlock(since.doc.firstChild)
          ? []
          : blocksOf(since.doc),
      changed: since.changed,
    },
  );
  return blocks.find((block) => block.node === "code_block");
}

export function writeCodeBlock(
  docs: RoomDocs,
  text: string,
  language: string | null,
  options: WriteOptions = {},
) {
  const previous = readCodeShape(docs);
  return writeDocument(
    docs,
    [
      {
        kind: "text",
        id: previous?.id ?? CODE_BLOCK_ID,
        node: "code_block",
        attrs: previous?.attrs ?? { language },
        inline: text ? [{ kind: "text", text, marks: {} }] : [],
      },
    ],
    { ...options, previous: previous ? [previous] : [] },
  );
}

export function readProseMirror(
  docs: RoomDocs,
  schema: Schema,
  since?: ProseMirrorSince,
  kept?: ReadonlySet<BlockId>,
): Node {
  if (isCodeSchema(schema)) {
    const stored = readCodeBlock(docs, schema, since);
    if (stored) return schema.topNodeType.create(null, stored);
    const empty = schema.nodes.code_block.create({ id: UNSTORED_CODE_BLOCK_ID });
    return schema.topNodeType.create(null, empty);
  }
  const blocks = readDocument(
    docs,
    since && { blocks: blocksOf(since.doc), changed: since.changed },
    kept,
  );
  return docOf(schema, blocks);
}

export function writeProseMirror(
  docs: RoomDocs,
  doc: Node,
  options: Omit<WriteOptions, "previous"> & { previous?: Node } = {},
) {
  const { previous, ...rest } = options;
  return writeDocument(docs, blocksOf(doc), {
    ...rest,
    previous: previous && blocksOf(previous),
  });
}
