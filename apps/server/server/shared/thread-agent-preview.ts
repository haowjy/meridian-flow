import type { ResolvedAgentConfiguration } from "@meridian/contracts/agents";
import type { PromptBakeAgent } from "@meridian/contracts/threads";

export type ThreadAgentPreviewSetup = Pick<ResolvedAgentConfiguration, "model" | "effort"> & {
  agent: PromptBakeAgent | null;
};
