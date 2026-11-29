import {
  applyOps as applyShapeOps,
  type BlockId,
  COMMENT_MARK,
  COMMENT_STYLE_PREFIX,
  type RoomDocs,
  readDocument,
  type ShapeBlock,
  type ShapeOp,
  unitEditors,
  type WriteOptions,
} from "@meridian/document-model";
import { blocksOf, inlineOf, nodeOf } from "@meridian/loro-prosemirror";
import { newBlockId, withBlockIds, withoutBlockIds } from "@meridian/prosemirror-schema";
import type { Node as PMNode, Schema } from "prosemirror-model";
import type { BlockRef, DocHandle } from "../handles.js";
import type { AgentEditModel, EditOp, ProjectedBlock } from "../ports/model.js";
import { fullHashForBlockId, uniqueHashPrefixes } from "./block-hash.js";

export class LoroDocument {
  private blocks: ShapeBlock[] | null = null;
  private hashes: Map<BlockId, string> | null = null;
  private readonly refs = new Map<BlockId, LoroBlock>();

  constructor(
    readonly docs: RoomDocs,
    readonly schema: Schema,
    public write: WriteOptions = {},
  ) {}

  top(): readonly ShapeBlock[] {
    this.blocks ??= readDocument(this.docs);
    return this.blocks;
  }

  hashOf(id: BlockId): string {
    if (!this.hashes) {
      const ids = this.top().map((block) => block.id);
      const prefixes = uniqueHashPrefixes(ids.map(fullHashForBlockId));
      this.hashes = new Map(ids.map((blockId, index) => [blockId, prefixes[index]]));
    }
    const hash = this.hashes.get(id);
    if (hash === undefined) throw new Error(`Block ${id} is not in the document`);
    return hash;
  }

  ref(id: BlockId): LoroBlock {
    let ref = this.refs.get(id);
    if (!ref) {
      ref = { id, document: this };
      this.refs.set(id, ref);
    }
    return ref;
  }

  shape(id: BlockId): ShapeBlock | undefined {
    return this.top().find((block) => block.id === id);
  }

  apply(ops: readonly ShapeOp[]): ReturnType<typeof applyShapeOps> {
    const result = applyShapeOps(this.docs, ops, { ...this.write, newBlockId });
    if (result.ok)
      for (const [from, to] of result.renamed) {
        const ref = this.refs.get(from);
        if (!ref) continue;
        this.refs.delete(from);
        ref.id = to;
        this.refs.set(to, ref);
      }
    this.forget();
    return result;
  }

  forget(): void {
    this.blocks = null;
    this.hashes = null;
  }
}

export interface LoroBlock {
  id: BlockId;
  readonly document: LoroDocument;
}

export const toLoroHandle = (document: LoroDocument): DocHandle => document as unknown as DocHandle;
export const loroDocumentOf = (handle: DocHandle): LoroDocument =>
  handle as unknown as LoroDocument;
const refOf = (block: LoroBlock): BlockRef => block as unknown as BlockRef;
const blockOf = (ref: BlockRef): LoroBlock => ref as unknown as LoroBlock;

export type LoroDocumentModel = AgentEditModel & { schema: Schema };

export function loroModel(schema: Schema): LoroDocumentModel {
  const nodeFor = (block: LoroBlock): PMNode => {
    const shape = block.document.shape(block.id);
    if (!shape) throw new Error(`Block ${block.id} is not in the document`);
    return nodeOf(schema, shape);
  };
  return {
    schema,

    getBlocks: (doc) => {
      const document = loroDocumentOf(doc);
      return document.top().map((block) => refOf(document.ref(block.id)));
    },

    getBlockId: (ref) => {
      const block = blockOf(ref);
      return block.document.hashOf(block.id);
    },

    getDocumentBlockIds: (doc) => {
      const document = loroDocumentOf(doc);
      return document.top().map((block) => document.hashOf(block.id));
    },

    isLive: (ref) => {
      const block = blockOf(ref);
      return block.document.shape(block.id) !== undefined;
    },

    getBlockType: (ref) => blockOf(ref).document.shape(blockOf(ref).id)?.node ?? "",

    getHeadingLevel: (ref) => {
      const shape = blockOf(ref).document.shape(blockOf(ref).id);
      const level = shape?.node === "paragraph" ? shape.attrs.level : undefined;
      return level == null ? undefined : Number(level);
    },

    getText: (ref) => nodeFor(blockOf(ref)).textContent,

    transact: (_doc, fn) => fn(),

    insertBlocks(doc, after, parsed) {
      const document = loroDocumentOf(doc);
      const blocks = blocksOf(
        schema.topNodeType.create(
          null,
          parsed.blocks.map((block) => withBlockIds(block)),
        ),
      );
      if (blocks.length === 0) return [];
      const anchor = after ? blockOf(after).id : null;
      const result = document.apply([{ kind: "insert", parent: null, after: anchor, blocks }]);
      if (!result.ok) throw new Error(result.message);
      return blocks.map((block) => refOf(document.ref(block.id)));
    },

    deleteBlock(doc, ref) {
      const result = loroDocumentOf(doc).apply([{ kind: "delete", block: blockOf(ref).id }]);
      if (!result.ok) throw new Error(result.message);
    },

    recordPieces(doc, a, b) {
      const result = loroDocumentOf(doc).apply([
        { kind: "pieces", blocks: [blockOf(a).id, blockOf(b).id] },
      ]);
      if (!result.ok) throw new Error(result.message);
    },

    applyOps(doc, ref, ops) {
      const document = loroDocumentOf(doc);
      const block = blockOf(ref);
      const shape = document.shape(block.id);
      if (!shape) return invalid(`block ${block.id} is not in the document`);
      const lowered: ShapeOp[] = [];
      for (const op of ops) {
        const shaped = shapeOp(schema, shape, op);
        if (typeof shaped === "string")
          return invalid(`Cannot apply a ${op.kind} operation: ${shaped}`);
        lowered.push(shaped);
      }
      const result = document.apply(lowered);
      if (!result.ok) return result;
      const textEnds = lowered.flatMap((op) => {
        if (op.kind === "text") {
          let shift = 0;
          let offset: number | undefined;
          for (const splice of op.splices) {
            const size = splice.content.reduce(
              (units, item) => units + (item.kind === "text" ? item.text.length : 1),
              0,
            );
            offset = splice.from + shift + size;
            shift += size - (splice.to - splice.from);
          }
          if (offset === undefined)
            for (const format of op.formats) offset = Math.max(offset ?? 0, format.to);
          return offset === undefined
            ? []
            : [{ block: result.renamed.get(op.block) ?? op.block, offset }];
        }
        if (op.kind === "attrs" && op.unit !== undefined)
          return [{ block: result.renamed.get(op.block) ?? op.block, offset: op.unit + 1 }];
        return [];
      });
      return { ok: true, textEnds };
    },

    unitEditors(ref, path) {
      const { document, id } = blockOf(ref);
      const shape = document.shape(id);
      const node = shape && shapeAt(shape, path);
      const rule = node?.kind === "text" ? document.docs.shape.node(node.node) : undefined;
      if (!node || !rule) return () => undefined;
      const editors = unitEditors(document.docs.textOf(node.id), rule, document.docs.shape);
      return (unit) => editors[unit];
    },

    projectBlocks(doc) {
      const document = loroDocumentOf(doc);
      return document.top().map(
        (block): ProjectedBlock => ({
          ref: refOf(document.ref(block.id)),
          key: block.id,
          hash: document.hashOf(block.id),
          fullHash: fullHashForBlockId(block.id),
          node: withoutBlockIds(nodeOf(schema, block)),
        }),
      );
    },
  };
}

function invalid(message: string) {
  return { ok: false as const, code: "invalid_write" as const, message };
}

function shapeAt(block: ShapeBlock, path: readonly number[]): ShapeBlock | undefined {
  let node: ShapeBlock | undefined = block;
  for (const index of path) {
    if (node?.kind !== "container") return undefined;
    node = node.children[index];
  }
  return node;
}

function shapeOp(schema: Schema, block: ShapeBlock, op: EditOp): ShapeOp | string {
  const node = shapeAt(block, op.path);
  if (!node) return "its path does not address a block";
  switch (op.kind) {
    case "text":
      if (node.kind !== "text") return `${node.id} is not a textblock`;
      return {
        kind: "text",
        block: node.id,
        splices: op.splices.map(({ from, to, content }) => ({
          from,
          to,
          content: inlineOf(content),
        })),
        formats: op.formats.map(({ from, to, mark, attrs }) => ({
          from,
          to,
          mark: styleKey(mark, attrs),
          value: attrs,
        })),
      };
    case "attrs":
      return {
        kind: "attrs",
        block: node.id,
        attrs: op.attrs,
        ...(op.unit === undefined ? {} : { unit: op.unit }),
      };
    case "delete":
      if (op.path.length === 0) return "a block does not delete itself";
      return { kind: "delete", block: node.id };
    case "insert": {
      if (node.kind !== "container") return `${node.id} holds no blocks`;
      const after = op.after < 0 ? null : node.children[op.after]?.id;
      if (after === undefined) return "no child to insert after";
      return {
        kind: "insert",
        parent: node.id,
        after,
        blocks: op.nodes.map((child) => shapeBlockOf(schema, withBlockIds(child))),
      };
    }
  }
}

function shapeBlockOf(schema: Schema, node: PMNode): ShapeBlock {
  const [block] = blocksOf(schema.topNodeType.create(null, [node]));
  return block;
}

function styleKey(mark: string, attrs: Record<string, unknown> | null): string {
  if (mark === COMMENT_MARK && attrs?.id != null)
    return `${COMMENT_STYLE_PREFIX}${String(attrs.id)}`;
  return mark;
}
