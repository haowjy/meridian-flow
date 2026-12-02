import type { DraftId, WorkId } from "@meridian/contracts";
import { newId } from "@meridian/project-tree";
import type { WorkDraftDisposal } from "../../projects/index.js";
import type { TreeListStore } from "../../tree/index.js";
import type { Drafts } from "../domain/drafts.js";
import { type DraftTreeList, planDraftDisposal } from "./drizzle-draft-tree-lists.js";
import { discardTreeRecords } from "./drizzle-work-tree-discard.js";

export function createDrizzleWorkDraftDisposal(deps: {
  drafts: Pick<Drafts, "namedBy" | "readForWrite">;
  treeLists: Pick<TreeListStore, "read" | "submit">;
}): WorkDraftDisposal {
  async function dispose(
    workId: WorkId,
    lineageRootIds: readonly string[],
  ): Promise<{ releasedObjects: readonly string[]; draftIds: readonly DraftId[] }> {
    const named = (await deps.drafts.namedBy({ workId, lineageRootIds })).sort();
    const draftIds: DraftId[] = [];
    let list: DraftTreeList | undefined;
    for (const draftId of named) {
      const draft = await deps.drafts.readForWrite(draftId);
      if (!draft) continue;
      list ??= { kind: "project", projectId: draft.projectId };
      draftIds.push(draftId);
    }
    if (list) {
      const pending = await planDraftDisposal(deps.treeLists, list, draftIds);
      for (const draftId of pending)
        await discardTreeRecords(deps, { draftId, list, commandId: newId() });
    }
    return { releasedObjects: [], draftIds };
  }

  return {
    withDisposal(workId, run) {
      return run((roots) => dispose(workId, roots));
    },
  };
}
