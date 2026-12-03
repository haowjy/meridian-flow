import { fullHashForBlockId, uniqueHashPrefixes } from "../model/block-hash.js";
import type { LoroBlock } from "../model/loro-model.js";
import type { ProjectedBlock } from "../model/types.js";

export interface HashLocateContext {
  projected: readonly ProjectedBlock[];
  blocks: readonly LoroBlock[];
  fullHashes?: readonly string[];
}

const contexts = new WeakMap<readonly ProjectedBlock[], HashLocateContext>();

export function hashLocateContext(projected: readonly ProjectedBlock[]): HashLocateContext {
  let ctx = contexts.get(projected);
  if (!ctx) {
    ctx = {
      projected,
      blocks: projected.map((block) => block.ref),
    };
    contexts.set(projected, ctx);
  }
  return ctx;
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
  ctx.fullHashes ??= ctx.projected.map(({ key }) => fullHashForBlockId(key));
  const fullHashes = ctx.fullHashes;
  const matches =
    normalized.length === 0
      ? []
      : ctx.projected.filter((_, i) => fullHashes[i].startsWith(normalized));
  if (matches.length > 1) {
    return {
      ok: false,
      code: "ambiguous",
      message: ambiguousHashMessage(hash, ctx.projected, fullHashes, matches),
      matches: matches.map((match) => match.ref),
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
  hash: string,
  projected: readonly ProjectedBlock[],
  fullHashes: readonly string[],
  matches: readonly ProjectedBlock[],
): string {
  const labels = uniqueHashPrefixes(fullHashes);
  const candidateHashes = matches.map((match) => labels[projected.indexOf(match)]).join(", ");
  return `Block hash "${hash}" is ambiguous (matches: ${candidateHashes}).`;
}

function hashNotFoundMessage(hash: string): string {
  return `Block hash "${hash}" was not found in the version your writes change. Hashes from \`version: "live"\` can't target it.`;
}
