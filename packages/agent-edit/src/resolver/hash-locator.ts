import type { DocumentModel, LoroBlock } from "../model/loro-model.js";
import type { ProjectedBlock } from "../model/types.js";

export interface HashLocateContext {
  model: DocumentModel;
  projected: readonly ProjectedBlock[];
  blocks: readonly LoroBlock[];
}

export function hashLocateContext(
  model: DocumentModel,
  projected: readonly ProjectedBlock[],
): HashLocateContext {
  return { model, projected, blocks: projected.map((block) => block.ref) };
}

export type HashLocationFailure =
  | { ok: false; code: "not_found"; message: string }
  | { ok: false; code: "ambiguous"; message: string; matches: LoroBlock[] };

export type HashLocationResult =
  | { ok: true; block: LoroBlock; index: number; blocks: readonly LoroBlock[] }
  | HashLocationFailure;

export function locateBlockByHash(
  ctx: HashLocateContext,
  hash: string,
  options: { notFoundMessage?: string } = {},
): HashLocationResult {
  const normalized = hash.trim().toLowerCase();
  const matches =
    normalized.length === 0
      ? []
      : ctx.projected.filter((block) => block.fullHash.startsWith(normalized));
  if (matches.length > 1) {
    const refs = matches.map((match) => match.ref);
    return {
      ok: false,
      code: "ambiguous",
      message: ambiguousHashMessage(ctx.model, hash, refs),
      matches: refs,
    };
  }
  const [match] = matches;
  if (!match) {
    return {
      ok: false,
      code: "not_found",
      message: options.notFoundMessage ?? hashNotFoundMessage(hash),
    };
  }
  return { ok: true, block: match.ref, index: ctx.projected.indexOf(match), blocks: ctx.blocks };
}

function ambiguousHashMessage(
  model: Pick<DocumentModel, "getBlockId">,
  hash: string,
  matches: readonly LoroBlock[],
): string {
  const candidateHashes = matches.map((match) => model.getBlockId(match)).join(", ");
  return `Block hash "${hash}" is ambiguous (matches: ${candidateHashes}).`;
}

function hashNotFoundMessage(hash: string): string {
  return `Block hash "${hash}" was not found in the version your writes change. Hashes from \`version: "live"\` can't target it.`;
}
