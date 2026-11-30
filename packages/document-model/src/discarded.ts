import type { Frontiers } from "loro-crdt";
import { inMap } from "./handles.js";
import { isDraftTextPeer } from "./peer.js";
import { UNTRACKED_ORIGIN } from "./removals.js";
import type { RoomDocs } from "./room-docs.js";
import {
  blockOfText,
  DISCARDED_MAP,
  overrideMap,
  STRUCTURE_MAPS,
  type TextDocKey,
} from "./shape.js";
import { type DiscardedChange, removalOf, StructureView } from "./structure.js";
import { docVersion } from "./version.js";
import { commitStructure, type DocChange, StructureWriter } from "./write.js";

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function recordOf(value: unknown): DiscardedChange | undefined {
  if (!object(value)) return undefined;
  const { docs, values, shown, removed } = value;
  if (
    !object(docs) ||
    !Object.values(docs).every(
      (version) =>
        object(version) && Object.values(version).every((end) => Number.isSafeInteger(end)),
    ) ||
    !Array.isArray(values) ||
    !values.every(
      (value) =>
        Array.isArray(value) &&
        value.length === 3 &&
        STRUCTURE_MAPS.some((name) => name === value[0]) &&
        typeof value[1] === "string",
    ) ||
    !Array.isArray(shown) ||
    !shown.every((id) => typeof id === "string") ||
    !Array.isArray(removed) ||
    !removed.every((id) => typeof id === "string")
  )
    return undefined;
  return { docs, values, shown, removed } as DiscardedChange;
}

export class DiscardedChanges {
  private at?: Frontiers;
  private readonly records = new Map<string, DiscardedChange>();
  private readonly byText = new Map<TextDocKey, Set<string>>();

  reopen(
    docs: RoomDocs,
    changed: Iterable<TextDocKey>,
    mergeText: (key: TextDocKey) => (DocChange & { key: TextDocKey }) | undefined,
  ): DocChange[] {
    const candidates = this.sync(docs);
    const changes: DocChange[] = [];
    const check = (key: TextDocKey) => {
      for (const id of this.byText.get(key) ?? []) candidates.add(id);
    };
    for (const key of changed) check(key);
    for (const id of candidates) {
      candidates.delete(id);
      const record = this.records.get(id);
      if (!record || !this.late(docs, record)) continue;
      const before = docs.structure.frontiers();
      const view = new StructureView(docs);
      for (const [name, key, value] of record.values)
        if (view.override(name, key) === undefined)
          inMap(docs.structure, overrideMap(name), (map) => map.set(key, value as never));
      const writer = new StructureWriter(docs, view);
      for (const id of record.removed) {
        const removal = removalOf(view.override("order", id));
        if (removal) writer.set("order", id, removal.at);
      }
      inMap(docs.structure, DISCARDED_MAP, (map) => map.delete(id));
      const commit = commitStructure(docs, before, { origin: UNTRACKED_ORIGIN });
      if (commit) changes.push(commit);
      this.drop(id);
      const shown = new Set(record.shown);
      for (const key of Object.keys(record.docs) as TextDocKey[]) {
        if (!shown.has(blockOfText(key))) continue;
        const change = mergeText(key);
        if (!change) continue;
        changes.push(change);
        check(change.key);
      }
    }
    this.at = docs.structure.frontiers();
    return changes;
  }

  private late(docs: RoomDocs, record: DiscardedChange): boolean {
    return (Object.entries(record.docs) as [TextDocKey, Record<string, number>][]).some(
      ([key, seen]) => {
        const doc = docs.doc(key);
        return (
          doc &&
          [...docVersion(doc)].some(
            ([peer, end]) => isDraftTextPeer(peer) && end > (seen[peer] ?? 0),
          )
        );
      },
    );
  }

  private sync(docs: RoomDocs): Set<string> {
    const { structure } = docs;
    const now = structure.frontiers();
    const changed = new Set<string>();
    if (this.at && structure.cmpFrontiers(this.at, now) === 0) return changed;
    const at = this.at;
    this.at = now;
    const diff =
      at &&
      structure.diff(at, now, true).find(([name]) => name === `cid:root-${DISCARDED_MAP}:Map`)?.[1];
    const keys = at ? (diff?.type === "map" ? Object.keys(diff.updated) : []) : undefined;
    if (keys?.length === 0) return changed;
    inMap(structure, DISCARDED_MAP, (map) => {
      for (const id of keys ?? map.keys()) {
        this.drop(id);
        const record = recordOf(map.get(id));
        if (!record) continue;
        changed.add(id);
        this.records.set(id, record);
        for (const key of Object.keys(record.docs) as TextDocKey[]) {
          const ids = this.byText.get(key) ?? new Set();
          ids.add(id);
          this.byText.set(key, ids);
        }
      }
    });
    return changed;
  }

  private drop(id: string) {
    const record = this.records.get(id);
    if (!record) return;
    this.records.delete(id);
    for (const key of Object.keys(record.docs) as TextDocKey[]) {
      const ids = this.byText.get(key);
      ids?.delete(id);
      if (ids?.size === 0) this.byText.delete(key);
    }
  }
}
