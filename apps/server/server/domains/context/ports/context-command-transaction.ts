import type { DraftId, DraftOwner, ThreadId, UserId } from "@meridian/contracts";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { ContextScheme } from "./context-port.js";

export type ContextCommandScope = { scheme: ContextScheme; workId: string | null };

export type ContextCommandDraft = {
  owner: DraftOwner;
  draftId: DraftId;
  threadId: ThreadId | null;
  userId: UserId;
};

export type ContextCommandOptions = {
  draft?: ContextCommandDraft;
  copy?: true;
};

export type ContextCommandActiveDraft = { id: DraftId };

export type ContextCommandContext = {
  draft: ContextCommandActiveDraft | null;
  closed?: ClosedOwnerWhy | "purged";
};

export type ContextCommandScopes = readonly ContextCommandScope[];

export interface ContextCommandTransaction {
  run<T>(
    operation: (command: ContextCommandContext) => Promise<T>,
    scopes?: ContextCommandScopes,
    options?: ContextCommandOptions,
  ): Promise<T>;
}
