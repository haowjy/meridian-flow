import { documentSnapshots, type StoredFrontiers } from "@meridian/database/schema";
import { type DocVersion, docVersion } from "@meridian/document-model";
import { sql } from "drizzle-orm";
import type { LoroDoc, PeerID } from "loro-crdt";
import type { DrizzleDb } from "./drizzle-transaction.js";

type SnapshotRow<Key extends string> = { roomKey: string; docKey: Key; doc: LoroDoc };

// Five parameters a row, under Postgres's 65,534 a statement: a long note has a row per block.
const SNAPSHOT_WRITE_BATCH = 1000;

// Each doc's version is read at its export: a room imports into its docs without a lock, so a
// version read after the insert's awaits can cover a batch the row lacks.
export async function writeSnapshots<Key extends string>(
  tx: DrizzleDb,
  rows: readonly SnapshotRow<Key>[],
): Promise<{ bytes: number; stored: Map<Key, DocVersion> }> {
  const stored = new Map<Key, DocVersion>();
  if (rows.length === 0) return { bytes: 0, stored };
  let bytes = 0;
  for (let start = 0; start < rows.length; start += SNAPSHOT_WRITE_BATCH) {
    const values = rows
      .slice(start, start + SNAPSHOT_WRITE_BATCH)
      .map(({ roomKey, docKey, doc }) => {
        stored.set(docKey, docVersion(doc));
        const snapshot = doc.export({ mode: "snapshot" });
        bytes += snapshot.byteLength;
        return {
          roomKey,
          docKey,
          snapshot: Buffer.from(snapshot.buffer, snapshot.byteOffset, snapshot.byteLength),
          frontiers: storedFrontiers(doc),
          historyMark: storedFrontiers(doc),
        };
      });
    await tx
      .insert(documentSnapshots)
      .values(values)
      .onConflictDoUpdate({
        target: [documentSnapshots.roomKey, documentSnapshots.docKey],
        set: {
          snapshot: sql`excluded.snapshot`,
          frontiers: sql`excluded.frontiers`,
          savedAt: sql`now()`,
        },
      });
  }
  return { bytes, stored };
}

export const storedFrontiers = (doc: LoroDoc): StoredFrontiers =>
  doc.frontiers().map(({ peer, counter }) => ({ peer, counter }));

export const loroFrontiers = (frontiers: StoredFrontiers) =>
  frontiers.map(({ peer, counter }) => ({ peer: peer as PeerID, counter }));

// `frontiersToVV` throws for a peer id the doc lacks (loro-crdt 1.18, though its changelog says it returns undefined)
export function holdsFrontiers(doc: LoroDoc | undefined, frontiers: StoredFrontiers): boolean {
  if (!doc) return false;
  try {
    const vector = doc.frontiersToVV(loroFrontiers(frontiers));
    vector?.free();
    return vector !== undefined;
  } catch {
    return false;
  }
}

export function sameFrontiers(a: StoredFrontiers, b: StoredFrontiers): boolean {
  return (
    a.length === b.length &&
    a.every(({ peer, counter }) => b.some((id) => id.peer === peer && id.counter === counter))
  );
}
