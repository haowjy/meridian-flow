import type { ParsedContent } from "@meridian/markup";
import type { AgentEditCodec, AgentEditCodecFactory } from "../codec-adapter.js";
import type { LoroDocument } from "../model/loro-model.js";
import type { ProjectedBlock } from "../model/types.js";
import { hashLocateContext } from "../resolver/hash-locator.js";
import {
  headingSectionFragments,
  resolveScope,
  resolveSearchScope,
  type ScopeResult,
} from "../resolver/scope.js";
import type { AgentEditBlockItem } from "./model-result.js";
import type { ReadCommand } from "./types.js";

export interface DocumentRenderAddress {
  filePath: string;
  fragment?: string;
}

export type ReadBlockSelection =
  | {
      ok: true;
      selected: readonly ProjectedBlock[];
      projected: readonly ProjectedBlock[];
    }
  | { ok: false; code: "not_found" | "invalid_write"; message: string; documentBlocks?: number };

export interface RenderedRead {
  format: "full" | "outline";
  blocks: AgentEditBlockItem[];
  documentBlocks: number;
}

export type ParseForCommandResult =
  | { ok: true; parsed: ParsedContent }
  | { ok: false; message: string };

export function selectReadBlocks(
  doc: LoroDocument,
  command: ReadCommand,
  address: DocumentRenderAddress,
): ReadBlockSelection {
  const projected = doc.project();
  const scopeContext = hashLocateContext(projected);
  const scopeSelection = (result: ScopeResult): ReadBlockSelection => {
    if (result.ok) {
      const { startIndex, blocks } = result.scope;
      return {
        ok: true,
        selected: projected.slice(startIndex, startIndex + blocks.length),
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
  if (address.fragment) return scopeSelection(resolveScope(scopeContext, `#${address.fragment}`));
  if (command.around !== undefined) {
    return scopeSelection(resolveSearchScope(scopeContext, undefined, command.around));
  }
  if (command.in !== undefined) return scopeSelection(resolveScope(scopeContext, command.in));
  return { ok: true, selected: projected, projected };
}

export function renderRead(
  { selected, projected }: Extract<ReadBlockSelection, { ok: true }>,
  codec: Pick<AgentEditCodec, "serializeSelection">,
  format: "full" | "outline",
): RenderedRead {
  const headingBlocks =
    format === "outline" ? selected.filter((block) => block.ref.headingLevel() !== undefined) : [];
  const outline = headingBlocks.length > 0;
  const shown = outline ? headingBlocks : selected;
  const at = new Map(projected.map((block, index) => [block, index]));
  const picked = shown.map((block) => at.get(block) as number);
  const entries = codec.serializeSelection(
    projected.map((block) => block.node),
    projected.map((block) => block.hash),
    picked,
  );
  const items: RenderedRead["blocks"] = shown.map((block, index) => {
    const { body, gap } = entries[index];
    const beside = !outline && index > 0 && picked[index] === picked[index - 1] + 1;
    return {
      hash: block.hash,
      body,
      ...(beside && gap.length > 1 ? { gapLine: gap.slice(1, -1) } : {}),
    };
  });
  if (outline) {
    const fragments = headingSectionFragments(hashLocateContext(projected));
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

export function parseForCommand(
  codec: AgentEditCodecFactory,
  content: string,
): ParseForCommandResult {
  try {
    return { ok: true, parsed: codec.parse(content) };
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : String(cause) };
  }
}
