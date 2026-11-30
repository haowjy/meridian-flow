import type { Database } from "@meridian/database";
import { lockWorkChats } from "../../../shared/thread-work-lock.js";
import type { TurnReversalServiceDeps } from "../domain/turn-reversal-service.js";

export function createDrizzleReversalLocks(db: Database): TurnReversalServiceDeps["lockChats"] {
  return async ({ receiptWorkIds, threadId }) => {
    await lockWorkChats(db, receiptWorkIds, {
      includeMarked: true,
      runtimeThreadLock: true,
      extraThreadIds: [threadId],
    });
  };
}
