import type { Turn } from "@meridian/contracts/threads";
import { CompactionMetadataCodec } from "../../threads/index.js";

export function previousAttemptRejectedAsTooLarge(
  turns: readonly Turn[],
  currentTurnId: string,
  ownerKind: "compaction",
): boolean {
  const byId = new Map(turns.map((turn) => [turn.id, turn]));
  const current = byId.get(currentTurnId);
  const stepBack = (child: Turn, parentId: string | null | undefined): Turn | undefined =>
    parentId == null
      ? undefined
      : (byId.get(parentId) ??
        turns
          .filter((turn) => turn.position < child.position)
          .reduce<Turn | undefined>(
            (latest, turn) => (!latest || turn.position > latest.position ? turn : latest),
            undefined,
          ));
  let turn = current ? stepBack(current, current.prevTurnId) : undefined;
  while (turn) {
    if (turn.status !== "pending") {
      if (ownerKind === "compaction" && turn.role === "compaction")
        return (
          CompactionMetadataCodec.safeParse(turn.metadata).data?.reason === "request_too_large"
        );
    }
    turn = stepBack(turn, turn.prevTurnId);
  }
  return false;
}
