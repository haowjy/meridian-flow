import type { ThreadId, TurnId } from "@meridian/contracts/runtime";

type TurnUsageOwner = { userId: string; turnId: TurnId };

export type ThreadUsageOwner = TurnUsageOwner & { rootThreadId: string; threadId: ThreadId };
export type ModelUsageOwner = ThreadUsageOwner | (TurnUsageOwner & { playSessionId: string });
export type SandboxUsageOwner = { userId: string; sandbox: true };
export type CreditUsageOwner = ModelUsageOwner | SandboxUsageOwner;
