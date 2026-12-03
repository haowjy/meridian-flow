import { type DocumentRoom, loroRoomName } from "@meridian/contracts/protocol";
import {
  type BlockId,
  blockOfText,
  type CommitAuthor,
  type DocKey,
  freshServerPeerId,
  type ShapeBlock,
  STRUCTURE_KEY,
} from "@meridian/document-model";
import type { Frontiers } from "loro-crdt";
import { type DocumentObservation, observeDocument } from "../document-observation.js";
import {
  authorsSince,
  type FrontierLookup,
  observedDocument,
  sameFrontiers,
  usableIn,
} from "../frontier.js";
import { LoroDocument } from "../model/loro-model.js";
import type { DocumentView } from "../view/document-view.js";
import type { InternalWriteResult } from "./internal-result.js";
import type { AgentEditConcurrentGroup } from "./model-result.js";

export interface ListingSource {
  view: DocumentView;
  copy: LoroDocument;
  room: DocumentRoom;
  documentId: string;
  recording?: FrontierLookup;
  planning?: FrontierLookup;
  ownTurn: string | null;
  ownRemoved: ReadonlySet<string>;
  authorOfTurn(turnId: string): Promise<string | null>;
  onFailed(cause: unknown): void;
}

export async function recordObservation(
  result: InternalWriteResult,
  source: ListingSource,
): Promise<InternalWriteResult> {
  if (!source.recording) return result;
  const blocks = result.model?.blocks ?? [];
  const advancesLabels = blocks.some((group) => group.items.length > 0);
  const shown = new Set(
    blocks.flatMap((group) =>
      group.extent === "full"
        ? group.items.flatMap(({ blockId }) => (blockId ? [blockId] : []))
        : [],
    ),
  );
  let frontier: ReturnType<typeof observeDocument>;
  try {
    frontier = observeDocument(
      source.copy,
      loroRoomName(source.room),
      shown,
      advancesLabels ? "replace" : undefined,
    );
    const recorded = await observedDocument(source.recording, source.documentId);
    const label =
      source.view.numbering && source.planning
        ? (await observedDocument(source.planning, source.documentId)).label
        : recorded.label;
    const groups = await listing(source, { ...recorded, label }, advancesLabels);
    return groups.length
      ? { ...result, frontier, model: { ...result.model, concurrent: { groups } } }
      : { ...result, frontier };
  } catch (cause) {
    source.onFailed(cause);
    return { ...result, frontier };
  }
}

type Changes = { changed: Set<BlockId>; removed: Set<BlockId>; overwritten: Set<BlockId> };

async function listing(
  source: ListingSource,
  { seen, label }: DocumentObservation,
  advancesLabels: boolean,
): Promise<AgentEditConcurrentGroup[]> {
  if (!seen.size) return [];
  const { copy } = source;
  const docs = copy.docs;
  const top = copy.top();
  const now = new Set(top.map(({ id }) => id));
  const byAuthor = new Map<string, Changes>();
  const labels = new Map<string, string | null>();
  const authorsOf = async (key: DocKey, from: Frontiers): Promise<Set<string>> => {
    const doc = key === STRUCTURE_KEY ? docs.structure : docs.textOf(blockOfText(key));
    const out = new Set<string>();
    if (!doc || !usableIn(doc, from) || sameFrontiers(doc.frontiers(), from)) return out;
    for (const by of authorsSince(doc, from)) {
      const label = await labelOf(source, by, labels);
      if (label) out.add(label);
    }
    return out;
  };
  const note = (authors: Set<string>, kind: keyof Changes, id: BlockId) => {
    for (const author of authors) {
      const changes = byAuthor.get(author) ?? {
        changed: new Set(),
        removed: new Set(),
        overwritten: new Set(),
      };
      changes[kind].add(id);
      byAuthor.set(author, changes);
    }
  };

  const byStructure = new Map<string, { at: Frontiers; ids: Set<BlockId> }>();
  for (const [id, { cut, texts }] of seen) {
    const structure = cut.get(STRUCTURE_KEY) as Frontiers;
    const key = JSON.stringify(structure);
    const baseline = byStructure.get(key) ?? { at: structure, ids: new Set() };
    baseline.ids.add(id);
    byStructure.set(key, baseline);
    const kind = now.has(id) ? "changed" : source.ownRemoved.has(id) ? "overwritten" : null;
    if (!kind) continue;
    for (const key of texts) {
      const at = cut.get(key);
      if (at && key === docs.shownTextKey(blockOfText(key)))
        note(await authorsOf(key, at), kind, id);
    }
  }

  const removedIds = new Set<BlockId>();
  if (copy.codeFiletype === null) {
    for (const { at, ids } of byStructure.values()) {
      const authors = await authorsOf(STRUCTURE_KEY, at);
      if (authors.size === 0) continue;
      const then = docs.at(new Map([[STRUCTURE_KEY, at]]), freshServerPeerId());
      try {
        const previous = new LoroDocument(then, copy.schema);
        const before = previous.top();
        for (const id of structurallyChanged(before, top))
          if (ids.has(id)) note(authors, "changed", id);
        for (const { id } of before)
          if (ids.has(id) && !now.has(id) && !source.ownRemoved.has(id)) {
            note(authors, "removed", id);
            removedIds.add(id);
          }
      } finally {
        then.free();
      }
    }
  }
  if (!byAuthor.size) return [];

  const projected = copy.project();
  const currentIds = projected.map(({ key }) => key);
  const previousIds = label?.blockIds ?? currentIds;
  const numbering = source.view.numbering;
  const oldLabels = numbering?.labels(previousIds);
  const byId = numbering
    ? numbering.labels(advancesLabels ? currentIds : previousIds)
    : removedIds.size
      ? source.view.concurrentLabels(projected, [...removedIds])
      : new Map(source.view.labels(projected).map((name, index) => [currentIds[index], name]));

  const pick = (ids: Set<string>, labels: ReadonlyMap<string, string>): string[] | undefined => {
    const found = [...ids].flatMap((id) => {
      const name = labels.get(id);
      return name === undefined ? [] : [name];
    });
    return found.length ? found : undefined;
  };
  const groups: AgentEditConcurrentGroup[] = [];
  for (const [author, changes] of byAuthor) {
    const changed = pick(changes.changed, byId);
    const removed = pick(changes.removed, oldLabels ?? byId);
    const overwritten = oldLabels
      ? pick(changes.overwritten, oldLabels)
      : changes.overwritten.size
        ? [...changes.overwritten].map(source.view.overwrittenLabel)
        : undefined;
    if (changed || removed || overwritten)
      groups.push({
        author,
        ...(changed ? { changed } : {}),
        ...(removed ? { removed } : {}),
        ...(overwritten ? { overwritten } : {}),
      });
  }
  return groups;
}

async function labelOf(
  source: ListingSource,
  by: CommitAuthor | undefined,
  cache: Map<string, string | null>,
): Promise<string | null> {
  if (!by) return "the user";
  if (!("turn" in by)) return "the user's Apply or Discard";
  const { turn } = by;
  if (turn === source.ownTurn) return null;
  let label = cache.get(turn);
  if (label === undefined) {
    label = (await source.authorOfTurn(turn)) ?? "another agent";
    cache.set(turn, label);
  }
  return label;
}

function structurallyChanged(
  before: readonly ShapeBlock[],
  after: readonly ShapeBlock[],
): BlockId[] {
  const signature = (block: ShapeBlock): string =>
    JSON.stringify([
      block.node,
      block.attrs,
      block.kind === "container" ? block.children.map((child) => [child.id, signature(child)]) : [],
    ]);
  const then = new Map(before.map((block) => [block.id, signature(block)]));
  const common = new Set(after.filter((block) => then.has(block.id)).map((block) => block.id));
  const previousOf = (blocks: readonly ShapeBlock[]) => {
    const out = new Map<BlockId, BlockId | null>();
    let last: BlockId | null = null;
    for (const block of blocks) {
      if (!common.has(block.id)) continue;
      out.set(block.id, last);
      last = block.id;
    }
    return out;
  };
  const prevThen = previousOf(before);
  const prevNow = previousOf(after);
  return after
    .filter(
      (block) =>
        then.get(block.id) !== signature(block) ||
        (common.has(block.id) && prevThen.get(block.id) !== prevNow.get(block.id)),
    )
    .map((block) => block.id);
}
