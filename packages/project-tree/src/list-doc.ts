import type { LoroDoc, LoroList } from "loro-crdt";
import type { SettleRecord, TreeRecord } from "./record.js";

const lists = new WeakMap<LoroDoc, ReturnType<typeof loroList>>();

export function listOf(doc: LoroDoc) {
  const held = lists.get(doc);
  if (held) return held;
  const list = loroList(doc);
  lists.set(doc, list);
  return list;
}

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function loroList(doc: LoroDoc) {
  const ops: LoroList = doc.getList("ops");
  const settle: LoroList = doc.getList("settle");
  let depth = 0;
  // Cache decoded list values by identity between appends because readers compare records by identity
  let records: unknown[] = [];
  let settles: SettleRecord[] = [];
  return {
    records: () => {
      if (records.length !== ops.length) records = ops.toArray();
      return records;
    },
    settles: () => {
      if (settles.length !== settle.length) settles = settle.toArray() as SettleRecord[];
      return settles;
    },
    recordCount: () => ops.length,
    settleCount: () => settle.length,
    pushRecords: (added: readonly TreeRecord[]) => {
      const synced = records.length === ops.length;
      for (const record of added) {
        const copy = plain(record);
        ops.push(copy);
        if (synced) records.push(copy);
      }
    },
    pushSettles: (added: readonly SettleRecord[]) => {
      const synced = settles.length === settle.length;
      for (const entry of added) {
        const copy = plain(entry);
        settle.push(copy);
        if (synced) settles.push(copy);
      }
    },
    transact: (change: () => void, origin: string) => {
      depth++;
      try {
        change();
      } finally {
        depth--;
        if (depth === 0) doc.commit({ origin });
      }
    },
  };
}

export function listMark(doc: LoroDoc): string {
  const list = listOf(doc);
  return `${list.recordCount()}/${list.settleCount()}`;
}
