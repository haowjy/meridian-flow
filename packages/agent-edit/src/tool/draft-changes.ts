import {
  type BlockId,
  changedBlocks,
  type RoomDocs,
  type ShapeBlock,
  structureValues,
} from "@meridian/document-model";
import type { Schema } from "prosemirror-model";
import type { AgentEditCodec } from "../codec-adapter.js";
import { wordDiff } from "../diff/tokens.js";
import { toHashline } from "../model/hashline.js";
import { LoroDocument } from "../model/loro-model.js";
import type { ProjectedBlock } from "../model/types.js";

export function draftChangeLines(docs: RoomDocs, schema: Schema, codec: AgentEditCodec): string[] {
  const live = docs.live;
  if (!live) throw new Error("draftChangeLines needs a draft copy");
  const changes = changedBlocks(docs);
  if (changes.length === 0) return [];
  const fork = side(new LoroDocument(docs, schema), codec);
  const base = side(new LoroDocument(live, schema), codec);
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
  const hashOf = (id: BlockId) => (fork.hash.get(id) ?? base.hash.get(id)) as string;

  return order
    .filter((id) => tops.has(id))
    .map((id) => {
      const was = base.body.get(id);
      const now = fork.body.get(id);
      const body =
        was === undefined
          ? `{++${escaped(now as string)}++}`
          : now === undefined
            ? `{--${escaped(was)}--}`
            : critic(was, now);
      return toHashline(hashOf(id), `${moved(id) ? "{>>moved<<}" : ""}${body}`);
    });
}

function side(doc: LoroDocument, codec: AgentEditCodec) {
  const topOf = new Map<BlockId, BlockId>();
  const walk = (block: ShapeBlock, root: BlockId) => {
    topOf.set(block.id, root);
    if (block.kind === "container") for (const child of block.children) walk(child, root);
  };
  for (const block of doc.top()) walk(block, block.id);
  const projected: readonly ProjectedBlock[] = doc.project();
  const entries = codec.serializeSelection(
    projected.map((block) => block.node),
    projected.map((block) => block.hash),
    projected.map((_, index) => index),
  );
  return {
    topOf,
    order: projected.map((block) => block.key),
    body: new Map(projected.map((block, index) => [block.key, entries[index].body])),
    hash: new Map(projected.map((block) => [block.key, block.hash])),
  };
}

function critic(was: string, now: string): string {
  const parts = wordDiff(was, now);
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const next = parts[i + 1];
    if (part.kind === "same") out += escaped(part.text);
    else if (next && next.kind !== "same") {
      const [was, now] = part.kind === "removed" ? [part, next] : [next, part];
      out += `{~~${escaped(was.text)}~>${escaped(now.text)}~~}`;
      i++;
    } else
      out += part.kind === "added" ? `{++${escaped(part.text)}++}` : `{--${escaped(part.text)}--}`;
  }
  return out;
}

const escaped = (text: string) => text.replace(/([+\-~<=])\}/g, "$1\\}").replace(/~>/g, "~\\>");
