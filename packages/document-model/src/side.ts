import { readInline } from "./read.js";
import type { RoomDocs } from "./room-docs.js";
import { type BlockId, type InlineItem, type NodeRule, sameValue } from "./shape.js";
import { StructureView } from "./structure.js";

export class Side {
  readonly view: StructureView;
  private readonly inlines = new Map<BlockId, InlineItem[]>();

  constructor(readonly docs: RoomDocs) {
    this.view = new StructureView(docs);
  }

  rule(id: BlockId): NodeRule | undefined {
    const node = this.view.node(id);
    return node === undefined ? undefined : this.docs.shape.node(node);
  }

  inline(id: BlockId): InlineItem[] {
    let items = this.inlines.get(id);
    if (!items) {
      const rule = this.rule(id);
      items = rule?.textblock ? readInline(this.docs.textOf(id), rule, this.docs.shape) : [];
      this.inlines.set(id, items);
    }
    return items;
  }
}

export function blockDiffers(live: Side, fork: Side, id: BlockId): boolean {
  for (const name of ["parent", "order", "node"] as const)
    if (!sameValue(live.view.value(name, id), fork.view.value(name, id))) return true;
  if (!sameValue(live.view.attrs(id), fork.view.attrs(id))) return true;
  return live.rule(id)?.textblock === true && !sameValue(live.inline(id), fork.inline(id));
}
