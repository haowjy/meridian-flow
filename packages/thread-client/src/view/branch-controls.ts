import type { Turn } from "@meridian/contracts/protocol";

export type BranchControls = {
  /** Zero-based position of this turn within `siblingIds`. */
  index: number;
  total: number;
  prevId: string | null;
  nextId: string | null;
};

export function branchControlsFor(turn: Pick<Turn, "id" | "siblingIds">): BranchControls | null {
  const { siblingIds } = turn;
  if (siblingIds.length < 2) return null;
  const index = siblingIds.indexOf(turn.id);
  if (index < 0) return null;
  return {
    index,
    total: siblingIds.length,
    prevId: index > 0 ? (siblingIds[index - 1] ?? null) : null,
    nextId: index + 1 < siblingIds.length ? (siblingIds[index + 1] ?? null) : null,
  };
}
