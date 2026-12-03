import type { DraftId, WorkId } from "@meridian/contracts";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { documentForks } from "@meridian/database/schema";
import { newId } from "@meridian/project-tree";
import { inArray } from "drizzle-orm";
import {
  currentDrizzleDb,
  requireWriteKeys,
  runAfterDrizzleCommit,
} from "../../../shared/drizzle-transaction.js";
import type { WorkDraftDisposal } from "../../projects/index.js";
import { type TreeListStore, writeKeysForLists } from "../../tree/index.js";
import type { Drafts } from "../domain/drafts.js";
import {
  listsHoldingDrafts,
  lockDraftForPurge,
  planDraftDisposal,
} from "./drizzle-draft-tree-lists.js";
import { discardTreeRecords } from "./drizzle-work-tree-discard.js";

export function createDrizzleWorkDraftDisposal(deps: {
  db: Database;
  endRooms?(rooms: readonly DocumentRoom[]): Promise<void>;
  drafts: Pick<Drafts, "namedBy" | "readForWrite">;
  treeLists: Pick<TreeListStore, "read" | "submit">;
}): WorkDraftDisposal {
  async function dispose(
    workId: WorkId,
    lineageRootIds: readonly string[],
  ): Promise<{ releasedObjects: readonly string[]; draftIds: readonly DraftId[] }> {
    const named = (await deps.drafts.namedBy({ workId, lineageRootIds })).sort();
    const draftIds: DraftId[] = [];
    for (const draftId of named) {
      const draft = await deps.drafts.readForWrite(draftId);
      if (!draft) continue;
      await lockDraftForPurge(deps.db, draftId);
      const lists = await listsHoldingDrafts(deps.db, [draftId]);
      requireWriteKeys(writeKeysForLists(lists));
      for (const list of lists) {
        const pending = await planDraftDisposal(deps.treeLists, list, [draftId]);
        if (pending.length) await discardTreeRecords(deps, { draftId, list, commandId: newId() });
      }
      draftIds.push(draftId);
    }
    if (deps.endRooms && draftIds.length) {
      const forks = await currentDrizzleDb(deps.db)
        .select({ draftId: documentForks.draftId, documentId: documentForks.documentId })
        .from(documentForks)
        .where(inArray(documentForks.draftId, draftIds));
      runAfterDrizzleCommit(() =>
        deps.endRooms?.(
          forks.map((fork) => ({
            ...fork,
            draftId: fork.draftId as DraftId,
            kind: "fork",
          })),
        ),
      );
    }
    return { releasedObjects: [], draftIds };
  }

  return {
    withDisposal(workId, run) {
      return run((roots) => dispose(workId, roots));
    },
  };
}
