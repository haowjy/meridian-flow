import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import { type OwnerFate, previewOwnerFate, readOwnerFate } from "../../shared/draft-owner.js";
import type { DrizzleDb } from "../../shared/drizzle-transaction.js";
import type { TreeList } from "./ports/tree-list-store.js";

export type ClosedSource = { why: ClosedOwnerWhy };

function scratchOwner(list: TreeList) {
  if (list.kind === "work-scratch")
    return {
      projectId: list.projectId,
      scratchOwner: { kind: "work" as const, workId: list.workId },
    };
  if (list.kind === "lineage-scratch")
    return {
      projectId: list.projectId,
      scratchOwner: {
        kind: "lineage" as const,
        projectId: list.projectId,
        rootThreadId: list.rootThreadId,
      },
    };
  return null;
}

export async function readTreeOwnerFate(db: DrizzleDb, list: TreeList): Promise<OwnerFate> {
  const owner = scratchOwner(list);
  return owner ? readOwnerFate(db, owner) : null;
}

export async function previewTreeOwnerFate(db: DrizzleDb, list: TreeList): Promise<OwnerFate> {
  const owner = scratchOwner(list);
  return owner ? previewOwnerFate(db, owner) : null;
}
