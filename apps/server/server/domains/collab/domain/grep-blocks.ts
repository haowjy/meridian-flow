import { destinationFreeBlocks, grepBlockText } from "@meridian/agent-edit";
import type {
  AgentEditCodecFactory,
  DocumentModel,
  LoroDocument,
} from "@meridian/agent-edit/integration";

type ProjectedBlock = ReturnType<DocumentModel["projectBlocks"]>[number];

export type GrepBlock = {
  block: ProjectedBlock;
  destinationFree: string;
  text: string;
};

export function grepBlocksOf(
  doc: LoroDocument,
  model: DocumentModel,
  markup: AgentEditCodecFactory["markup"],
  verbatim: boolean,
): GrepBlock[] {
  const blocks = model.projectBlocks(doc);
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
