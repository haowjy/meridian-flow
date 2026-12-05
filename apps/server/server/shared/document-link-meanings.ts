import { type DocumentId, type LinkView, parseLinkRef } from "@meridian/contracts";
import { linkAheadRefs } from "@meridian/database/schema";
import { inArray } from "drizzle-orm";
import type { DrizzleDb } from "./drizzle-transaction.js";
import { isUuid } from "./uuid.js";

export function readAheadMeanings(tx: DrizzleDb, ids: readonly string[]) {
  const valid = [...new Set(ids.filter(isUuid))];
  return valid.length
    ? tx
        .select({
          aheadId: linkAheadRefs.aheadId,
          settled: linkAheadRefs.settledDocumentId,
          drafts: linkAheadRefs.draftBindings,
        })
        .from(linkAheadRefs)
        .where(inArray(linkAheadRefs.aheadId, valid))
    : [];
}

export async function documentLinkTargets(
  tx: DrizzleDb,
  view: LinkView,
  refs: Iterable<string | null>,
) {
  const targets = new Map<string, DocumentId>();
  const ahead = new Map<
    string,
    Extract<NonNullable<ReturnType<typeof parseLinkRef>>, { kind: "ahead" }>
  >();
  for (const ref of refs) {
    if (!ref) continue;
    const parsed = parseLinkRef(ref);
    if (parsed?.kind === "doc") targets.set(ref, parsed.documentId as DocumentId);
    else if (parsed?.kind === "ahead") ahead.set(ref, parsed);
  }
  const meanings = new Map(
    (
      await readAheadMeanings(
        tx,
        [...ahead.values()].map(({ aheadId }) => aheadId),
      )
    ).map((row) => [row.aheadId, row]),
  );
  for (const [ref, { aheadId, targetDocumentId }] of ahead) {
    const meaning = meanings.get(aheadId);
    const target = meaning
      ? (meaning.settled ?? (view.kind === "draft" ? meaning.drafts[view.draftId] : undefined))
      : targetDocumentId;
    if (target) targets.set(ref, target as DocumentId);
  }
  return targets;
}

export function changedLinkRefs(before: Iterable<string>, after: Iterable<string>) {
  const old = new Set(before);
  const next = new Set(after);
  return [...[...old].filter((ref) => !next.has(ref)), ...[...next].filter((ref) => !old.has(ref))];
}
