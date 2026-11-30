import type { Frontiers } from "loro-crdt";
import { inMap } from "./handles.js";
import type { PeerId } from "./peer.js";
import { UNTRACKED_ORIGIN } from "./removals.js";
import type { RoomDocs } from "./room-docs.js";
import { blockOfText, DISCARDED_MAP, type TextDocKey } from "./shape.js";
import { type DiscardedChange, discardedChangeOf } from "./structure.js";
import { commitStructure, type DocChange } from "./write.js";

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
    return (Object.entries(record.docs) as [TextDocKey, Record<PeerId, number>][]).some(
      ([key, seen]) =>
        docs.hasUnreadDraftText(key, new Map(Object.entries(seen) as [PeerId, number][])),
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
        const record = discardedChangeOf(map.get(id));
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
