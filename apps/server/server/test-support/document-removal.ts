import type { Database } from "@meridian/database";
import { createDrizzleLinkAheadRegistry } from "../domains/context/adapters/drizzle-link-ahead-registry.js";
import { createDrizzleTreeListStore } from "../domains/context/adapters/drizzle-tree-list-store.js";
import { createTrashRemovals } from "../domains/context/adapters/trash-removals.js";

export function createTestRemovalDeps(db: Database) {
  const treeLists = createDrizzleTreeListStore({
    db,
    arrivals: createDrizzleLinkAheadRegistry(db, {}),
  });
  return { treeLists, removals: createTrashRemovals(db) };
}
