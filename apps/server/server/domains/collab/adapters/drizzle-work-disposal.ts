import type { DraftId, WorkId } from "@meridian/contracts";
import type { Database } from "@meridian/database";
import { newId } from "@meridian/project-tree";
import type { TreeListStore } from "../../context/ports/tree-list-store.js";
import type { WorkDraftDisposal } from "../../projects/index.js";
import type { Drafts } from "../domain/drafts.js";
import { planDraftDisposal } from "./drizzle-draft-tree-lists.js";
import { discardTreeRecords } from "./drizzle-work-tree-discard.js";

export function createDrizzleWorkDraftDisposal(
  db: Database,
  deps: {
    drafts: Pick<Drafts, "namedBy" | "readForWrite">;
    treeLists: Pick<TreeListStore, "read" | "submit">;
  },
): WorkDraftDisposal {
  async function dispose(
    workId: WorkId,
    lineageRootIds: readonly string[],
  ): Promise<{ releasedObjects: readonly string[]; draftIds: readonly DraftId[] }> {
    const named = (await deps.drafts.namedBy({ workId, lineageRootIds })).sort();
    const draftIds: DraftId[] = [];
    for (const draftId of named)
      if (await deps.drafts.readForWrite(draftId)) draftIds.push(draftId);
    const plan = await planDraftDisposal(db, deps.treeLists, draftIds);
    for (const [draftId, lists] of plan)
      await discardTreeRecords(deps, { draftId, lists, commandId: newId() });
    return { releasedObjects: [], draftIds };
  }

  return {
    withDisposal(workId, run) {
      return run((roots) => dispose(workId, roots));
    },
  };
}
