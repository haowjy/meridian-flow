import { destinationFreeBlocks, grepBlockText } from "@meridian/agent-edit";
import type { AgentEditCodecFactory, LoroDocument } from "@meridian/agent-edit/integration";

type ProjectedBlock = ReturnType<LoroDocument["project"]>[number];

export type GrepBlock = {
  block: ProjectedBlock;
  destinationFree: string;
  text: string;
};

export function grepBlocksOf(
  blocks: ReturnType<LoroDocument["project"]>,
  markup: AgentEditCodecFactory["markup"],
  verbatim: boolean,
): GrepBlock[] {
  const free = destinationFreeBlocks(
    markup,
    blocks.map((block) => block.node),
  );
  return blocks.map((block, index) => ({
    block,
    destinationFree: free[index] as string,
    text: grepBlockText(free[index] as string, block.node, verbatim),
  }));
}
