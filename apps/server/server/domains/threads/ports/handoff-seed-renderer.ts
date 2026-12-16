import type { PromptBake, Thread, Turn } from "@meridian/contracts/threads";
import type { AgentRevisionBinding } from "../../packages/index.js";

export type HandoffSeedRenderer = {
  renderSeed(input: {
    owner: Thread;
    cutoffTurn: Turn;
    destinationBinding: AgentRevisionBinding;
    inheritedBake: PromptBake | null;
  }): Promise<{ modelText: string }>;
};
