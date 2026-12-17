import type { ShapeBlock } from "@meridian/document-model";
import { blockOf } from "@meridian/loro-prosemirror";
import { mdxCodec } from "@meridian/markup";
import type { Node, Schema } from "@tiptap/pm/model";

const codecs = new WeakMap<Schema, ReturnType<typeof mdxCodec>>();

/** Markdown read the way the server reads a package file into its room, so identical text gets
 * identical blocks. The IDs are placeholders until `matchBase` pairs them with the document's. */
export function parseBase(schema: Schema, markdown: string): ShapeBlock[] {
  let codec = codecs.get(schema);
  if (!codec) {
    codec = mdxCodec({ schema });
    codecs.set(schema, codec);
  }
  let next = 0;
  const withIds = (node: Node): Node => {
    if (!node.isBlock) return node;
    const children: Node[] = [];
    node.forEach((child) => {
      children.push(withIds(child));
    });
    return node.type.create(
      { ...node.attrs, id: `base:${next++}` },
      node.isTextblock ? node.content : children,
      node.marks,
    );
  };
  return codec.parse(markdown).blocks.map((block) => blockOf(withIds(block)));
}

/** The base's blocks renamed to the document blocks they pair with: equal blocks first (a longest
 * common subsequence), then blocks of the same kind left between two equal ones, in order. A base
 * block left unpaired keeps a placeholder ID and shows as removed. */
export function matchBase(
  base: readonly ShapeBlock[],
  current: readonly ShapeBlock[],
): ShapeBlock[] {
  const pairs = new Map<number, number>();
  const equal = commonRun(base, current);
  let [i, j] = [0, 0];
  for (const [bi, ci] of [...equal, [base.length, current.length] as const]) {
    for (let at = j; i < bi; i++) {
      const found = current.findIndex(
        (block, index) => index >= at && index < ci && block.node === base[i].node,
      );
      if (found < 0) continue;
      pairs.set(i, found);
      at = found + 1;
    }
    if (bi < base.length) pairs.set(bi, ci);
    [i, j] = [bi + 1, ci + 1];
  }
  return base.map((block, index) => {
    const at = pairs.get(index);
    return at === undefined ? block : renamed(block, current[at]);
  });
}

function renamed(block: ShapeBlock, to: ShapeBlock): ShapeBlock {
  if (block.kind === "container" && to.kind === "container")
    return { ...block, id: to.id, children: matchBase(block.children, to.children) };
  return { ...block, id: to.id };
}

function commonRun(base: readonly ShapeBlock[], current: readonly ShapeBlock[]) {
  const a = base.map(contentKey);
  const b = current.map(contentKey);
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lengths[i][j] =
        a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
  const run: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) run.push([i++, j++]);
    else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++;
    else j++;
  }
  return run;
}

function contentKey(block: ShapeBlock): string {
  return JSON.stringify(withoutIds(block));
}

function withoutIds(block: ShapeBlock): unknown {
  return block.kind === "container"
    ? [block.node, block.attrs, block.children.map(withoutIds)]
    : [block.node, block.attrs, block.inline];
}
