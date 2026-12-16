import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { threads, treeLists } from "@meridian/database/schema";
import { eq, inArray } from "drizzle-orm";
import { draftHasLiveRoot, lineageHasLiveMember } from "../../../shared/draft-owner.js";
import {
  currentDrizzleDb,
  requireWriteKeys,
  runInDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import type { FileAccessChanges } from "../../file-policy/index.js";
import type { LinkAheadRegistry } from "../../tree/index.js";
import { LIVE_TREE, visibleDocuments } from "../../tree/index.js";
import type { ProjectHintPort } from "../ports/project-hints.js";

export interface LineageScratchLifecycle {
  reconcile(threadIds: readonly string[]): Promise<void>;
}

export function createDrizzleLineageScratchLifecycle(
  db: Database,
  arrivals?: Pick<LinkAheadRegistry, "settleArrivals">,
  liveness?: {
    fileAccessChanges: Pick<FileAccessChanges, "publish">;
    hints: ProjectHintPort;
  },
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
        for (const rootThreadId of rootIds) {
          const [root] = await currentDrizzleDb(db)
            .select({
              live: lineageHasLiveMember(rootThreadId),
              draftId: threads.draftId,
              draftLive: draftHasLiveRoot(threads.draftId),
            })
            .from(threads)
            .where(eq(threads.id, rootThreadId));
          if (root?.live && arrivals) {
            const visible = visibleDocuments(LIVE_TREE);
            const content = await currentDrizzleDb(db)
              .select({ id: visible.id })
              .from(visible)
              .innerJoin(treeLists, eq(treeLists.id, visible.listId))
              .where(eq(treeLists.rootThreadId, rootThreadId));
            await arrivals.settleArrivals(content.map(({ id }) => id as DocumentId));
          }
          await liveness?.fileAccessChanges.publish({
            rootThreadId,
            closed: root?.live ? undefined : "chat_frozen",
          });
          if (root?.draftId)
            await liveness?.fileAccessChanges.publish({
              draftId: root.draftId,
              closed: root.draftLive ? undefined : "chat_frozen",
            });
        }
        const named = await currentDrizzleDb(db)
          .select({ draft: threads.draftId, projectId: threads.projectId })
          .from(threads)
          .where(inArray(threads.id, rootIds));
        liveness?.hints.publishDraftHints(
          named.flatMap(({ draft, projectId }) =>
            draft ? [{ type: "draft-hint" as const, projectId, draft }] : [],
          ),
        );
      }),
  };
}
