import type { AgentEditCodec } from "../codec-adapter.js";
import type { ShownLinkLedger } from "../links/shown.js";
import type { LoroDocument } from "../model/loro-model.js";
import type { DocumentProjection, ProjectedBlock } from "../model/types.js";
import type { AgentEditBlockItem } from "../tool/model-result.js";
import type { ReadCommand } from "../tool/types.js";
import type { DocumentView, ScopeResult } from "./document-view.js";
import { resolveViewScope } from "./resolve-view.js";

export interface DocumentRenderAddress {
  filePath: string;
  fragment?: string;
}

export type ReadBlockSelection =
  | {
      ok: true;
      selected: readonly ProjectedBlock[];
      projected: DocumentProjection;
    }
  | { ok: false; code: "not_found" | "invalid_write"; message: string; documentBlocks?: number };

export interface RenderedRead {
  format: "full" | "outline";
  blocks: (AgentEditBlockItem & { blockId: string })[];
  documentBlocks: number;
}

export function selectReadBlocks(
  view: DocumentView,
  doc: LoroDocument,
  command: ReadCommand,
  address: DocumentRenderAddress,
  labelIds?: readonly string[],
): ReadBlockSelection {
  const projected = doc.project();
  const scopeSelection = (result: ScopeResult): ReadBlockSelection => {
    if (result.ok) {
      const byRef = new Map(projected.map((block) => [block.ref, block]));
      return {
        ok: true,
        selected: result.scope.blocks.map((ref) => byRef.get(ref) as ProjectedBlock),
        projected,
      };
    }
    if (result.code === "ambiguous") {
      const matches = new Set(result.matches);
      return {
        ok: true,
        selected: projected.filter((block) => matches.has(block.ref)),
        projected,
      };
    }
    return result;
  };
  if (address.fragment)
    return scopeSelection(
      resolveViewScope(view, projected, { in: `#${address.fragment}` }, labelIds, true),
    );
  if (command.around !== undefined) {
    return scopeSelection(
      resolveViewScope(view, projected, { around: command.around }, labelIds, true),
    );
  }
  if (command.in !== undefined)
    return scopeSelection(
      resolveViewScope(view, projected, { in: command.in, clampRangeEnd: true }, labelIds, true),
    );
  return { ok: true, selected: projected, projected };
}

export function renderRead(
  view: DocumentView,
  { selected, projected }: Extract<ReadBlockSelection, { ok: true }>,
  codec: Pick<AgentEditCodec, "serializeBlockBodies">,
  format: "full" | "outline",
  ledger?: ShownLinkLedger,
): RenderedRead {
  const headingBlocks =
    format === "outline" ? selected.filter((block) => block.ref.headingLevel() !== undefined) : [];
  const outline = headingBlocks.length > 0;
  const shown = outline ? headingBlocks : selected;
  const at = new Map(projected.map((block, index) => [block, index]));
  const picked = shown.map((block) => at.get(block) as number);
  const entries = codec.serializeBlockBodies(projected.map((block) => block.node));
  const labels = view.numbering.labels(projected.map(({ key }) => key));
  const items: RenderedRead["blocks"] = shown.map((block, index) => {
    const { body, gap } = entries[picked[index]];
    ledger?.record(block.key, block.node, body);
    const beside = !outline && index > 0 && picked[index] === picked[index - 1] + 1;
    return {
      hash: labels.get(block.key) as string,
      blockId: block.key,
      body,
      ...(beside && gap.length > 1 ? { gapLine: gap.slice(1, -1) } : {}),
    };
  });
  if (outline) {
    const fragments = view.outlineSections(projected);
    items.forEach((item, index) => {
      const section = fragments.get(shown[index].ref);
      if (section !== undefined) item.section = section;
    });
  }
  return {
    format: outline ? "outline" : "full",
    blocks: items,
    documentBlocks: projected.length,
  };
}
