import type { WriteCommand, WriteOutcome } from "@meridian/agent-edit/integration";
import type { ClosedOwnerWhy, Settlement } from "@meridian/contracts/commands";
import type {
  ModelEditKey,
  ModelEditOutcome,
  ModelEditToolResult,
} from "@meridian/contracts/drafts";
import type { ResultEvidence } from "../../../shared/model-evidence.js";
import type { RoutedWriteContext } from "./agent-edit-cores.js";

export class ModelEditRefusal extends Error {
  constructor(
    readonly toolResult: ModelEditToolResult,
    readonly evidence?: ResultEvidence,
  ) {
    super("A model edit was refused");
    this.name = "ModelEditRefusal";
  }
}

export type ModelWriteOwner = ClosedOwnerWhy | "purged" | null;

export type ModelEdits = {
  writeOwner(key: ModelEditKey): Promise<ModelWriteOwner>;
  run(input: {
    key: ModelEditKey;
    owner: { threadId: string; turnId: string };
    signal: AbortSignal;
    writesAccountFiles?: boolean;
    effect(owner: ModelWriteOwner): Promise<{
      toolResult: ModelEditToolResult;
      evidence?: ResultEvidence;
      settled?: Settlement[];
    }>;
  }): Promise<{ outcome: ModelEditOutcome; evidence?: ResultEvidence }>;
  resolve(key: ModelEditKey): Promise<ModelEditOutcome>;
  /**
   * The call's write at its destination, read, planned and appended under the lock the append
   * takes. Valid only inside a `run` effect: it joins that transaction.
   */
  write(command: WriteCommand, context: RoutedWriteContext): Promise<WriteOutcome>;
};
