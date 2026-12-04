import type { LoroDoc } from "loro-crdt";
import { inMap } from "./handles.js";
import { compareOrder } from "./order-key.js";
import type { PeerId } from "./peer.js";
import type { RoomDocs } from "./room-docs.js";
import {
  type Attrs,
  type BlockId,
  blockOfText,
  DISCARDED_MAP,
  type DocKey,
  DRAFT_TEXT_MAP,
  overrideMap,
  type ShapeSchema,
  STRUCTURE_MAPS,
  type StructureMap,
  type TextDocKey,
} from "./shape.js";
import type { DocVersion } from "./version.js";

const NONE: ReadonlySet<BlockId> = new Set();

type MapValues = Readonly<Record<string, unknown>>;

export interface Removal {
  at: string;
  seen: ReadonlyMap<DocKey, DocVersion>;
  discarded?: true;
  keepCaret?: false;
}

/**
 * Whether an `order` value is a key, so the block is in place. Anything else is a removal: a
 * record, or a malformed value a peer wrote (a peer can write any value into a map). A key is base-62 and never starts with `{`, so no read
 * parses a record to tell.
 */
export function isOrderKey(value: unknown): value is string {
  return typeof value === "string" && !value.startsWith("{");
}

type StoredRemoval = {
  at?: unknown;
  seen?: Record<DocKey, Record<PeerId, number>>;
  discarded?: unknown;
  keepCaret?: unknown;
};

export function removalOf(value: unknown): Removal | null {
  if (typeof value !== "string" || isOrderKey(value)) return null;
  let parsed: StoredRemoval;
  try {
    parsed = (JSON.parse(value) ?? {}) as StoredRemoval;
  } catch {
    return null;
  }
  const { at, seen, discarded, keepCaret } = parsed;
  if (!isOrderKey(at) || seen === null || typeof seen !== "object") return null;
  return {
    at,
    discarded: discarded === true ? true : undefined,
    keepCaret: keepCaret === false ? false : undefined,
    seen: new Map(
      Object.entries(seen).map(([key, version]) => [
        key as DocKey,
        new Map(Object.entries(version)) as DocVersion,
      ]),
    ),
  };
}

export const encodeRemoval = ({ at, seen, discarded, keepCaret }: Removal): string =>
  JSON.stringify({
    at,
    discarded,
    keepCaret,
    seen: Object.fromEntries([...seen].map(([key, version]) => [key, Object.fromEntries(version)])),
  });

export interface DiscardedChange {
  docs: Record<TextDocKey, Record<PeerId, number>>;
  shown: BlockId[];
  orders: BlockId[];
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function discardedChangeOf(value: unknown): DiscardedChange | undefined {
  if (!object(value)) return undefined;
  const { docs, shown, orders } = value;
  if (
    !object(docs) ||
    !Object.values(docs).every(
      (version) =>
        object(version) && Object.values(version).every((end) => Number.isSafeInteger(end)),
    ) ||
    !Array.isArray(shown) ||
    !shown.every((id) => typeof id === "string") ||
    !Array.isArray(orders) ||
    !orders.every((id) => typeof id === "string")
  )
    return undefined;
  return { docs, shown, orders } as DiscardedChange;
}

export interface DiscardedOverride {
  discardedOverride: string;
  reopen?: unknown;
  closed?: string;
}

export function discardedOverrideOf(raw: unknown): DiscardedOverride | undefined {
  return raw &&
    typeof raw === "object" &&
    "discardedOverride" in raw &&
    typeof raw.discardedOverride === "string"
    ? (raw as DiscardedOverride)
    : undefined;
}

export function shownOverride(raw: unknown, closed: (id: string) => boolean): unknown {
  const value = discardedOverrideOf(raw);
  if (!value) return raw;
  return closed(value.discardedOverride) ? value.closed : value.reopen;
}

export function shownOverrideOf(doc: LoroDoc, raw: unknown): unknown {
  return shownOverride(raw, (id) => inMap(doc, DISCARDED_MAP, (map) => map.get(id) !== undefined));
}

export interface DraftText {
  key: TextDocKey;
  seen: DocVersion;
}

export function draftTextKeyOf(doc: LoroDoc, id: BlockId): TextDocKey | undefined {
  return readDraftText(doc, id)?.key;
}

export function draftTextOf(doc: LoroDoc, id: BlockId): DraftText | null {
  const record = readDraftText(doc, id);
  return record && { key: record.key, seen: new Map(Object.entries(record.seen)) as DocVersion };
}

function readDraftText(doc: LoroDoc, id: BlockId) {
  const value = inMap(doc, DRAFT_TEXT_MAP, (map) => map.get(id));
  if (!value || typeof value !== "object" || !("key" in value) || !("seen" in value)) return null;
  const { key, seen } = value;
  if (
    typeof key !== "string" ||
    key === id ||
    blockOfText(key as TextDocKey) !== id ||
    !seen ||
    typeof seen !== "object" ||
    Array.isArray(seen)
  )
    return null;
  return { key: key as TextDocKey, seen };
}

interface ShowInput {
  placed(id: BlockId): boolean;
  parent(id: BlockId): BlockId | null | undefined;
  node(id: BlockId): string | undefined;
}

function showRule(
  shape: ShapeSchema,
  ids: readonly BlockId[],
  input: ShowInput,
): { parents: Map<BlockId, BlockId | null | undefined>; shown: Set<BlockId> } {
  const known = new Set(ids);
  const parents = new Map<BlockId, BlockId | null | undefined>();
  for (const id of ids) {
    const parent = input.parent(id);
    parents.set(id, typeof parent === "string" ? parent : parent === null ? null : undefined);
  }
  for (const id of ids) {
    const seen = new Map<BlockId, number>();
    const path: BlockId[] = [];
    let at: BlockId | null | undefined = id;
    while (typeof at === "string" && known.has(at)) {
      const index = seen.get(at);
      if (index !== undefined) {
        parents.set(path.slice(index).sort()[0], null);
        break;
      }
      seen.set(at, path.length);
      path.push(at);
      at = parents.get(at);
    }
  }
  const memo = new Map<BlockId, boolean>();
  const visit = (id: BlockId): boolean => {
    if (!known.has(id)) return false;
    const was = memo.get(id);
    if (was !== undefined) return was;
    memo.set(id, false);
    const parent = parents.get(id);
    const node = input.node(id);
    const shows =
      input.placed(id) &&
      node !== undefined &&
      shape.node(node) !== undefined &&
      (parent === null || (typeof parent === "string" && visit(parent)));
    memo.set(id, shows);
    return shows;
  };
  const shown = new Set(ids.filter(visit));
  const below = new Map<BlockId, BlockId[]>();
  for (const id of shown) {
    const parent = parents.get(id);
    if (typeof parent !== "string") continue;
    const list = below.get(parent);
    if (list) list.push(id);
    else below.set(parent, [id]);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of shown) {
      const parent = parents.get(id);
      const rule = shape.node(input.node(id) as string);
      const orphan = typeof parent === "string" && !shown.has(parent);
      const empty =
        rule?.required === true &&
        !rule.fillable &&
        !(below.get(id) ?? []).some(
          (child) => shown.has(child) && rule.accepts(input.node(child) as string),
        );
      if (orphan || empty) {
        shown.delete(id);
        changed = true;
      }
    }
  }
  return { parents, shown };
}

export class StructureView {
  readonly draft: boolean;
  private readonly base: Record<StructureMap, MapValues>;
  private readonly overrides: Record<StructureMap, MapValues> | null;
  private readonly attrIndex = new Map<BlockId, Record<string, unknown>>();
  private readonly parentOf: ReadonlyMap<BlockId, BlockId | null | undefined>;
  private readonly childrenOf = new Map<BlockId | null, BlockId[]>();
  private readonly orders = new Map<BlockId, string>();
  private below: Map<BlockId, BlockId[]> | undefined;
  readonly shown: ReadonlySet<BlockId>;
  readonly ids: readonly BlockId[];

  constructor(
    docs: RoomDocs,
    readonly kept: ReadonlySet<BlockId> = NONE,
  ) {
    const { structure: doc, draft, shape } = docs;
    this.draft = draft;
    const read = (name: string) => inMap(doc, name, (map) => map.toJSON() as MapValues);
    this.base = Object.fromEntries(STRUCTURE_MAPS.map((n) => [n, read(n)])) as Record<
      StructureMap,
      MapValues
    >;
    this.overrides = draft
      ? inMap(doc, DISCARDED_MAP, (discarded) => {
          const states = new Map<string, boolean>();
          const closed = (id: string) => {
            const cached = states.get(id);
            if (cached !== undefined) return cached;
            const value = discarded.get(id) !== undefined;
            states.set(id, value);
            return value;
          };
          return Object.fromEntries(
            STRUCTURE_MAPS.map((name) => {
              const values = read(overrideMap(name)) as Record<string, unknown>;
              for (const key in values) {
                const value = shownOverride(values[key], closed);
                if (value === undefined) delete values[key];
                else values[key] = value;
              }
              return [name, values];
            }),
          ) as Record<StructureMap, MapValues>;
        })
      : null;
    this.ids = [
      ...new Set([...Object.keys(this.base.order), ...Object.keys(this.overrides?.order ?? {})]),
    ].filter((id) => this.value("order", id) !== undefined);
    for (const key of new Set([
      ...Object.keys(this.base.attrs),
      ...Object.keys(this.overrides?.attrs ?? {}),
    ])) {
      const slash = key.lastIndexOf("/");
      if (slash <= 0) continue;
      const value = this.value("attrs", key);
      if (value === null || value === undefined) continue;
      const id = key.slice(0, slash);
      let attrs = this.attrIndex.get(id);
      if (!attrs) {
        attrs = {};
        this.attrIndex.set(id, attrs);
      }
      attrs[key.slice(slash + 1)] = value;
    }
    this.computeOrders();
    const { parents, shown } = showRule(shape, this.ids, {
      placed: (id) => this.orders.has(id),
      parent: (id) => this.value("parent", id) as BlockId | null | undefined,
      node: (id) => this.node(id),
    });
    this.parentOf = parents;
    this.shown = shown;
    for (const id of shown) {
      const parent = parents.get(id) as BlockId | null;
      let list = this.childrenOf.get(parent);
      if (!list) {
        list = [];
        this.childrenOf.set(parent, list);
      }
      list.push(id);
    }
    for (const list of this.childrenOf.values())
      list.sort((a, b) =>
        compareOrder(this.orders.get(a) as string, a, this.orders.get(b) as string, b),
      );
  }

  value(name: StructureMap, key: string): unknown {
    const override = this.override(name, key);
    return override === undefined ? this.base[name][key] : override;
  }

  baseValue(name: StructureMap, key: string): unknown {
    return this.base[name][key];
  }

  override(name: StructureMap, key: string): unknown {
    return this.overrides?.[name][key];
  }

  overrideKeys(name: StructureMap): string[] {
    return Object.keys(this.overrides?.[name] ?? {});
  }

  node(id: BlockId): string | undefined {
    const node = this.value("node", id);
    return typeof node === "string" ? node : undefined;
  }

  order(id: BlockId): string | null | undefined {
    const order = this.orders.get(id);
    if (order !== undefined) return order;
    return this.value("order", id) === undefined ? undefined : null;
  }

  removal(id: BlockId): Removal | null {
    return removalOf(this.value("order", id));
  }

  textKeysUnder(id: BlockId): BlockId[] {
    if (!this.below) {
      const below = new Map<BlockId, BlockId[]>();
      for (const [child, parent] of this.parentOf) {
        if (typeof parent !== "string") continue;
        const list = below.get(parent);
        if (list) list.push(child);
        else below.set(parent, [child]);
      }
      this.below = below;
    }
    const below = this.below;
    const out: BlockId[] = [];
    const walk = (at: BlockId) => {
      out.push(at);
      for (const child of below.get(at) ?? []) walk(child);
    };
    walk(id);
    return out;
  }

  attrs(id: BlockId): Attrs {
    return this.attrIndex.get(id) ?? {};
  }

  parent(id: BlockId): BlockId | null | undefined {
    return this.parentOf.get(id);
  }

  children(parent: BlockId | null): readonly BlockId[] {
    return this.childrenOf.get(parent) ?? [];
  }

  private computeOrders() {
    for (const id of this.ids) {
      const order = this.value("order", id);
      if (isOrderKey(order)) this.orders.set(id, order);
      else if (this.kept.has(id)) {
        const removal = removalOf(order);
        if (removal) this.orders.set(id, removal.at);
      }
    }
  }
}
