import type { DraftId, DraftOwner, ThreadId, UserId } from "@meridian/contracts";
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
  sourceIds?: readonly string[];
};

export type ContextCommandActiveDraft = { id: DraftId };

export type ContextCommandContext = {
  draft: ContextCommandActiveDraft | null;
};

export type ContextCommandScopes = readonly ContextCommandScope[];

export interface ContextCommandTransaction {
  run<T>(
    operation: (command: ContextCommandContext) => Promise<T>,
    scopes?: ContextCommandScopes,
    options?: ContextCommandOptions,
  ): Promise<T>;
}
