import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { threads, treeLists } from "@meridian/database/schema";
import { eq, inArray, sql } from "drizzle-orm";
import { lineageHasLiveMember } from "../../../shared/chat-drafts.js";
import {
  currentDrizzleDb,
  requireWriteKeys,
  runInDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import type { LinkAheadRegistry } from "../../tree/index.js";
import { LIVE_TREE, visibleDocuments } from "../../tree/index.js";

export interface LineageScratchLifecycle {
  reconcile(threadIds: readonly string[]): Promise<void>;
}

export function createDrizzleLineageScratchLifecycle(
  db: Database,
  arrivals?: Pick<LinkAheadRegistry, "settleArrivals">,
): LineageScratchLifecycle {
  return {
    reconcile: (threadIds) =>
      runInDrizzleTransaction(db, async () => {
        if (!threadIds.length) return;
        const roots = await currentDrizzleDb(db)
          .select({ id: threads.rootThreadId, projectId: threads.projectId })
          .from(threads)
          .where(inArray(threads.id, [...threadIds]));
        const rootIds = [...new Set(roots.map((root) => root.id))].sort();
        const projectIds = [...new Set(roots.map((root) => root.projectId))];
        requireWriteKeys({ projects: projectIds });
        if (!arrivals) return;
        const named = await currentDrizzleDb(db)
          .select({
            id: threads.id,
            live: lineageHasLiveMember(sql`threads.id`),
          })
          .from(threads)
          .where(inArray(threads.id, rootIds));
        const liveRoots = named.filter(({ live }) => live).map(({ id }) => id);
        if (liveRoots.length) {
          const visible = visibleDocuments(LIVE_TREE);
          const content = await currentDrizzleDb(db)
            .select({ id: visible.id })
            .from(visible)
            .innerJoin(treeLists, eq(treeLists.id, visible.listId))
            .where(inArray(treeLists.rootThreadId, liveRoots));
          await arrivals.settleArrivals(content.map(({ id }) => id as DocumentId));
        }
      }),
  };
}
