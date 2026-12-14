import type { Database } from "@meridian/database";
import { documentPreviousLocations } from "@meridian/database/schema";
import { and, eq, inArray } from "drizzle-orm";
import { chunks } from "../../shared/chunks.js";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";

export type VacatedLocation = { listId: string; path: string; documentId: string };
export type ClaimedLocation = { listId: string; path: string };

export async function recordLocationHistory(
  db: Database,
  history: { vacated: readonly VacatedLocation[]; claimed: readonly ClaimedLocation[] },
): Promise<void> {
  const tx = currentDrizzleDb(db);
  // Bound statement parameter counts, not the atomic operation. Every batch joins the same transaction.
  for (const [sourceId, entries] of bySource(history.vacated)) {
    for (const batch of chunks(entries, 500)) {
      await consumeClaims(db, sourceId, batch);
      await tx.insert(documentPreviousLocations).values(
        batch.map((entry) => ({
          listId: sourceId,
          path: entry.path,
          documentId: entry.documentId,
        })),
      );
    }
  }
  for (const [sourceId, entries] of bySource(history.claimed)) {
    for (const batch of chunks(entries, 500)) {
      await consumeClaims(db, sourceId, batch);
    }
  }
}

function bySource<T extends { listId: string }>(entries: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const entry of entries) {
    grouped.set(entry.listId, [...(grouped.get(entry.listId) ?? []), entry]);
  }
  return grouped;
}

async function consumeClaims(
  db: Database,
  sourceId: string,
  entries: readonly { path: string }[],
): Promise<void> {
  await currentDrizzleDb(db)
    .delete(documentPreviousLocations)
    .where(
      and(
        eq(documentPreviousLocations.listId, sourceId),
        inArray(
          documentPreviousLocations.path,
          entries.map((entry) => entry.path),
        ),
      ),
    );
}
