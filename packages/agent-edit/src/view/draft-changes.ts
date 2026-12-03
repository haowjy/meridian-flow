import {
  type BlockId,
  changedBlocks,
  type RoomDocs,
  type ShapeBlock,
  structureValues,
} from "@meridian/document-model";
import type { Schema } from "prosemirror-model";
import type { AgentEditCodec } from "../codec-adapter.js";
import { LoroDocument } from "../model/loro-model.js";
import type { DocumentView } from "./document-view.js";

export function draftChangeLines(
  docs: RoomDocs,
  schema: Schema,
  codec: AgentEditCodec,
  view: DocumentView,
  labelIds: readonly string[],
): string[] {
  const live = docs.live;
  if (!live) throw new Error("draftChangeLines needs a draft copy");
  const changes = changedBlocks(docs);
  if (changes.length === 0) return [];
  const fork = side(new LoroDocument(docs, schema), codec);
  const base = side(new LoroDocument(live, schema), codec);
  const labels = view.numbering.labels(labelIds);
  const tops = new Set(
    changes
      .flatMap((change) => change.blocks)
      .map((id) => fork.topOf.get(id) ?? base.topOf.get(id)),
  );

  const after = new Map<BlockId | null, BlockId[]>();
  let anchor: BlockId | null = null;
  for (const id of base.order) {
    if (fork.body.has(id)) anchor = id;
    else after.set(anchor, [...(after.get(anchor) ?? []), id]);
  }
  const order = [...(after.get(null) ?? [])];
  for (const id of fork.order) order.push(id, ...(after.get(id) ?? []));

  const forkValues = structureValues(docs);
  const liveValues = structureValues(live);
  const moved = (id: BlockId) =>
    fork.body.has(id) &&
    base.body.has(id) &&
    (["parent", "order"] as const).some(
      (map) => forkValues.value(map, id) !== liveValues.value(map, id),
    );

  return order
    .filter((id) => tops.has(id))
    .map((id) => view.changeLine(labels.get(id), base.body.get(id), fork.body.get(id), moved(id)));
}

function side(doc: LoroDocument, codec: AgentEditCodec) {
  const topOf = new Map<BlockId, BlockId>();
  const walk = (block: ShapeBlock, root: BlockId) => {
    topOf.set(block.id, root);
    if (block.kind === "container") for (const child of block.children) walk(child, root);
  };
  for (const block of doc.top()) walk(block, block.id);
  const projected = doc.project();
  const entries = codec.serializeBlockBodies(projected.map((block) => block.node));
  return {
    topOf,
    order: projected.map((block) => block.key),
    body: new Map(projected.map((block, index) => [block.key, entries[index].body])),
  };
}
