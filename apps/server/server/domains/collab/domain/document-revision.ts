import { bodyRange, type DocumentView } from "@meridian/agent-edit";
import {
  type AgentEditCodecFactory,
  cutRevision,
  type LoroDocument,
} from "@meridian/agent-edit/integration";
import { spelledLinks } from "@meridian/markup/links";
import type { SearchBlocksRead } from "../contracts.js";
import { grepBlocksOf } from "./grep-blocks.js";
import type { HolderLinkScope } from "./ports/document-link-scope.js";

export function viewRevision(revision: string, draft: string | null): string {
  return draft ? `${revision}:${draft}` : revision;
}

export function inView<T extends { revision: string | null }>(read: T, draft: string | null): T {
  return draft && read.revision ? { ...read, revision: viewRevision(read.revision, draft) } : read;
}

export function readSearchBlocks(
  view: DocumentView,
  doc: LoroDocument,
  version: Uint8Array,
  scope: HolderLinkScope,
  codecs: AgentEditCodecFactory,
  verbatim: boolean,
): SearchBlocksRead {
  const projected = doc.project();
  const grepBlocks = grepBlocksOf(projected, codecs.markup, verbatim);
  const bodies = codecs
    .forScope(scope)
    .serializeBlockBodies(grepBlocks.map(({ block }) => block.node));
  const labels = view.numbering.labels(projected.map(({ key }) => key));
  return {
    blocks: grepBlocks.map(({ block, destinationFree, text }, index) => ({
      blockId: block.key,
      label: labels.get(block.key) as string,
      body: bodies[index].body,
      destinationFree,
      text,
      verbatim,
      links: spelledLinks([block.node], scope),
    })),
    revision: cutRevision({ version, blocks: grepBlocks.map(({ block }) => block.node) }, scope),
    holder: { uri: scope.holder.uri, view: scope.holder.view },
    locate: (block, range) => bodyRange(codecs.markup, block.destinationFree, block.body, range),
  };
}
