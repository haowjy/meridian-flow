import type { ThreadId, TurnId } from "@meridian/contracts/runtime";

export type ThreadUsageOwner = {
  userId: string;
  turnId: TurnId;
  rootThreadId: string;
  threadId: ThreadId;
};
export type SandboxUsageOwner = { userId: string; sandbox: true };
export type CreditUsageOwner = ThreadUsageOwner | SandboxUsageOwner;
