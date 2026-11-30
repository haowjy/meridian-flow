import { getDrizzleTransactionLocal, setDrizzleTransactionLocal } from "./drizzle-transaction.js";

const approvedJoin = { name: "draft-write-join" };

export class DraftWriteJoinRefusedError extends Error {
  constructor() {
    super("A draft write may only join a command transaction that has locked nothing but Works");
    this.name = "DraftWriteJoinRefusedError";
  }
}

export function approveDraftWriteJoin(): void {
  if (!setDrizzleTransactionLocal(approvedJoin, true)) {
    throw new Error("approveDraftWriteJoin requires an ambient transaction");
  }
}

export function assertDraftWriteJoinAllowed(): void {
  if (getDrizzleTransactionLocal<boolean>(approvedJoin) !== true) {
    throw new DraftWriteJoinRefusedError();
  }
}
