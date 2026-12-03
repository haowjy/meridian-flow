import type { DocumentProjection } from "../model/types.js";
import type { DocumentView, ScopeRequest, ScopeResult } from "./document-view.js";

export function resolveViewScope(
  view: DocumentView,
  projected: DocumentProjection,
  request: ScopeRequest,
  labelIds?: readonly string[],
  allowGaps = false,
): ScopeResult {
  const positioned = view.numbering?.resolve(labelIds ?? projected.map(({ key }) => key), request);
  if (!positioned) return view.resolve(projected, request);
  if (!positioned.ok) return positioned;

  const index = new Map(projected.map(({ key }, index) => [key, index]));
  const indexes = positioned.blockIds.map((id) => index.get(id));
  const startIndex = indexes[0];
  if (
    startIndex === undefined ||
    indexes.some((at, offset) => at === undefined || (!allowGaps && at !== startIndex + offset))
  ) {
    return {
      ok: false,
      code: "not_found",
      message: "The selected blocks no longer form the requested span.",
    };
  }
  return {
    ok: true,
    scope: {
      kind: positioned.kind,
      blocks: indexes.map((at) => projected[at as number].ref),
      startIndex,
      endIndex: indexes.at(-1) as number,
    },
  };
}
