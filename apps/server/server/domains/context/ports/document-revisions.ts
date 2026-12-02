import type { ThreadId } from "@meridian/contracts/runtime";
import type { AgentLineage } from "../../file-policy/index.js";

export interface DocumentRevisions {
  current(input: {
    threadId: ThreadId;
    documentIds: readonly string[];
    lineage?: AgentLineage;
  }): Promise<Map<string, string | null>>;
}
