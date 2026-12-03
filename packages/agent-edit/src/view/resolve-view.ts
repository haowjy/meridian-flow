import type { DocumentProjection } from "../model/types.js";
import type { DocumentView, ScopeRequest, ScopeResult } from "./document-view.js";

export function resolveViewScope(
  view: DocumentView,
  projected: DocumentProjection,
  request: ScopeRequest,
  labelIds?: readonly string[],
  mode: "read" | "write" = "write",
): ScopeResult {
  const ids = labelIds ?? projected.map(({ key }) => key);
  const positioned = view.numbering.resolve(ids, request);
  if (!positioned) return view.resolve(projected, request);
  if (!positioned.ok) return positioned;

  const index = new Map(projected.map(({ key }, index) => [key, index]));
  const indexes = positioned.blockIds.map((id) => index.get(id));
  const survivors = indexes.filter((at) => at !== undefined);
  const startIndex = survivors[0];
  const center = positioned.kind === "around" ? positioned.centerId : undefined;
  const missingCenter = center !== undefined && !index.has(center);
  if (
    startIndex === undefined ||
    missingCenter ||
    (mode === "write" && indexes.some((at, offset) => at !== startIndex + offset))
  ) {
    const labels = view.numbering.labels(ids);
    const selected = mode === "read" && missingCenter ? [center] : positioned.blockIds;
    const span = view.labelList(selected.map((id) => labels.get(id) as string));
    const single = selected.length === 1;
    const subject = `${single ? "Paragraph" : "Paragraphs"} ${span}`;
    return {
      ok: false,
      code: "not_found",
      message:
        mode === "write"
          ? `${subject} ${single ? "has" : "have"} changed since you read ${single ? "it" : "them"}.`
          : `${subject} ${single ? "is" : "are"} no longer in the document.`,
    };
  }
  return {
    ok: true,
    scope: {
      kind: positioned.kind,
      blocks: survivors.map((at) => projected[at].ref),
      startIndex,
      endIndex: survivors[survivors.length - 1],
    },
  };
}
