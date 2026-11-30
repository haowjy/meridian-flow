import { isSourceRoot, SYSTEM_ACTOR, sourceIdOf, type TreeRecord } from "./record.js";
import { droppedRecords, listRecords, replayView } from "./view.js";
import type { TreeWriter } from "./writer.js";

export const PURGED_TREE_REASON = "Source or draft was purged";

export type Connection = {
  drafts: ReadonlySet<string>;
  sources: ReadonlySet<string>;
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
  const views = new Map<string | null, ReturnType<typeof replayView>>();
  const droppedNodes = new Set(
    droppedRecords(doc).flatMap(({ record }) => (record.type === "create" ? [record.node] : [])),
  );
  const missingSource = (source: string) => !connection.sources.has(source);
  const missingRoot = (node: string) => isSourceRoot(node) && missingSource(sourceIdOf(node));
  const namesGoneSource = (record: TreeRecord) =>
    (record.type === "create" && missingSource(record.source)) ||
    (record.type === "move" && missingRoot(record.parent));
  const needsProjection = all.some(namesGoneSource);
  const dropped: string[] = [];
  for (const record of records) {
    const parent = record.type === "create" || record.type === "move" ? record.parent : null;
    const directSourceGone = namesGoneSource(record) || (parent !== null && missingRoot(parent));
    const draftGone = record.draft !== null && !connection.drafts.has(record.draft);
    if (
      !draftGone &&
      !directSourceGone &&
      !droppedNodes.has(record.node) &&
      (!parent || !droppedNodes.has(parent))
    ) {
      if (!needsProjection) continue;
      let view = views.get(record.draft);
      if (!view) {
        view = replayView(doc, { draft: record.draft });
        views.set(record.draft, view);
      }
      const projected = view.nodes.get(record.node)?.source;
      if (
        !(projected && missingSource(projected)) &&
        !view.changes.get(record.id)?.sources.some(missingSource)
      )
        continue;
    }
    dropped.push(record.id);
    if (record.type === "create") droppedNodes.add(record.node);
  }
  if (dropped.length > 0)
    server.transact(() =>
      server.settle(SYSTEM_ACTOR, dropped, "dropped", { reason: PURGED_TREE_REASON }),
    );
  return { records, dropped };
}
