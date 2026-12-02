import { SYSTEM_ACTOR, type TreeRecord } from "./record.js";
import { droppedRecords, listRecords } from "./view.js";
import type { TreeWriter } from "./writer.js";

export type Connection = {
  drafts: ReadonlySet<string>;
};

export type Admission = {
  records: TreeRecord[];
  dropped: string[];
};

export function admit(server: TreeWriter, update: Uint8Array, connection: Connection): Admission {
  const { doc } = server;
  const held = new Set(listRecords(doc).map((record) => record.id));
  doc.import(update);
  const all = listRecords(doc);
  const records = all.filter((record) => !held.has(record.id));
  if (!records.length) return { records, dropped: [] };
  const droppedNodes = new Set(
    droppedRecords(doc).flatMap(({ record }) => (record.type === "create" ? [record.node] : [])),
  );
  const dropped: string[] = [];
  for (const record of records) {
    const parent = record.type === "create" || record.type === "move" ? record.parent : null;
    const draftGone = record.draft !== null && !connection.drafts.has(record.draft);
    if (!draftGone && !droppedNodes.has(record.node) && (!parent || !droppedNodes.has(parent))) {
      continue;
    }
    dropped.push(record.id);
    if (record.type === "create") droppedNodes.add(record.node);
  }
  if (dropped.length > 0)
    server.transact(() =>
      server.settle(SYSTEM_ACTOR, dropped, "dropped", { reason: "Draft was purged" }),
    );
  return { records, dropped };
}
