import type { AgentEditCodec } from "../codec-adapter.js";
import type { ShownLinkLedger } from "../links/shown.js";
import type { LoroDocument } from "../model/loro-model.js";
import type { DocumentProjection, ProjectedBlock } from "../model/types.js";
import type { AgentEditBlockItem, AgentEditReadTruncation } from "../tool/model-result.js";
import type { ReadCommand } from "../tool/types.js";
import type { DocumentView, ScopeResult } from "./document-view.js";
import { resolveViewScope } from "./resolve-view.js";

export const READ_TOKEN_LIMIT = 10_000;

function isCjkCodePoint(point: number): boolean {
  return (
    (point >= 0x2e80 && point <= 0x9fff) ||
    (point >= 0xac00 && point <= 0xd7af) ||
    (point >= 0xf900 && point <= 0xfaff) ||
    (point >= 0xff00 && point <= 0xffef) ||
    (point >= 0x20000 && point <= 0x3134f)
  );
}

function countTokenUnits(text: string): { nonCjkBytes: number; cjkCodePoints: number } {
  let nonCjkBytes = 0;
  let cjkCodePoints = 0;
  for (let i = 0; i < text.length; i++) {
    const point = text.codePointAt(i) as number;
    if (point > 0xffff) i++;
    if (isCjkCodePoint(point)) {
      cjkCodePoints++;
    } else if (point <= 0x7f) {
      nonCjkBytes += 1;
    } else if (point <= 0x7ff) {
      nonCjkBytes += 2;
    } else if (point <= 0xffff) {
      nonCjkBytes += 3;
    } else {
      nonCjkBytes += 4;
    }
  }
  return { nonCjkBytes, cjkCodePoints };
}

export function estimateReadTokens(text: string): number {
  const { nonCjkBytes, cjkCodePoints } = countTokenUnits(text);
  return Math.ceil(nonCjkBytes / 4 + cjkCodePoints * 1.2);
}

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
  truncated?: AgentEditReadTruncation;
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
    return scopeSelection(view.resolve(projected, { in: `#${address.fragment}` }));
  if (command.around !== undefined) {
    return scopeSelection(
      resolveViewScope(view, projected, { around: command.around }, labelIds, "read"),
    );
  }
  if (command.in !== undefined)
    return scopeSelection(
      resolveViewScope(view, projected, { in: command.in, clampRangeEnd: true }, labelIds, "read"),
    );
  return { ok: true, selected: projected, projected };
}

export function renderRead(
  view: DocumentView,
  { selected, projected }: Extract<ReadBlockSelection, { ok: true }>,
  codec: Pick<AgentEditCodec, "serializeBlockBodies">,
  format: "full" | "outline",
  ledger?: ShownLinkLedger,
  tokenLimit: number = READ_TOKEN_LIMIT,
): RenderedRead {
  const headingBlocks =
    format === "outline" ? selected.filter((block) => block.ref.headingLevel() !== undefined) : [];
  const outline = headingBlocks.length > 0;
  const shown = outline ? headingBlocks : selected;
  const at = new Map(projected.map((block, index) => [block, index]));
  const picked = shown.map((block) => at.get(block) as number);
  const entries = codec.serializeBlockBodies(projected.map((block) => block.node));
  const labels = view.numbering.labels(projected.map(({ key }) => key));
  const items: RenderedRead["blocks"] = [];
  let nonCjkBytes = 0;
  let cjkCodePoints = 0;
  let truncated: AgentEditReadTruncation | undefined;

  for (let index = 0; index < shown.length; index++) {
    const block = shown[index];
    const { body, gap } = entries[picked[index]];
    const hash = labels.get(block.key) as string;
    const beside = !outline && index > 0 && picked[index] === picked[index - 1] + 1;
    const gapLine = beside && gap.length > 1 ? gap.slice(1, -1) : undefined;
    if (!outline) {
      const renderedLine = view.blockLine(hash, body);
      const lineText =
        gapLine !== undefined ? `${gapLine}\n${renderedLine}\n` : `${renderedLine}\n`;
      const units = countTokenUnits(lineText);
      const nextNonCjkBytes = nonCjkBytes + units.nonCjkBytes;
      const nextCjkCodePoints = cjkCodePoints + units.cjkCodePoints;
      if (
        items.length > 0 &&
        Math.ceil(nextNonCjkBytes / 4 + nextCjkCodePoints * 1.2) > tokenLimit
      ) {
        const first = picked[0] + 1;
        const last = picked[index - 1] + 1;
        const next = picked[index] + 1;
        const selectionEnd = picked[shown.length - 1] + 1;
        const end = Math.min(selectionEnd, next + Math.max(items.length, 100) - 1);
        truncated = { first, last, next, end, tokenLimit };
        break;
      }
      nonCjkBytes = nextNonCjkBytes;
      cjkCodePoints = nextCjkCodePoints;
    }
    ledger?.record(block.key, block.node, body);
    items.push({
      hash,
      blockId: block.key,
      body,
      ...(gapLine !== undefined ? { gapLine } : {}),
    });
  }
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
    ...(truncated ? { truncated } : {}),
  };
}
