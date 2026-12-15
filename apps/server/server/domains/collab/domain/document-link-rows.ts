import {
  classifyWrittenLink,
  classifyWrittenSource,
  parseLinkRef,
  type WrittenLinkClass,
} from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { StoredLinkOccurrence } from "@meridian/markup/stored-links";

export type DocumentLinkRow = {
  linkKey: string;
  targetDocumentId: DocumentId | null;
  aheadId: string | null;
  address: string | null;
  occurrences: number;
  first: boolean;
};

const ASSET = /^asset:(.+)$/;

export function deriveDocumentLinkRows(input: {
  occurrences: readonly StoredLinkOccurrence[];
  holderUri: string | null;
  firstLinkIndex?: number;
}): DocumentLinkRow[] {
  const rows = new Map<string, DocumentLinkRow>();
  const firstIndex = input.firstLinkIndex ?? -1;
  for (let i = 0; i < input.occurrences.length; i++) {
    const occurrence = input.occurrences[i];
    if (!occurrence) continue;
    const row = rowFor(occurrence, input.holderUri, i === firstIndex);
    if (!row) continue;
    const existing = rows.get(row.linkKey);
    if (existing) {
      existing.occurrences++;
      existing.address ??= row.address;
      if (row.first) existing.first = true;
    } else {
      rows.set(row.linkKey, row);
    }
  }
  return [...rows.values()];
}

function rowFor(
  occurrence: StoredLinkOccurrence,
  holderUri: string | null,
  first: boolean,
): DocumentLinkRow | null {
  const written: WrittenLinkClass =
    occurrence.kind === "link"
      ? classifyWrittenLink(occurrence.href, holderUri)
      : classifyWrittenSource(occurrence.href, holderUri);
  if (occurrence.ref === null) {
    const asset = occurrence.kind === "link" ? null : ASSET.exec(occurrence.href);
    if (asset?.[1]) {
      const target = parseLinkRef(`doc:${asset[1]}`);
      return target?.kind === "doc"
        ? row(`asset:${target.documentId}`, target.documentId as DocumentId, null, null, first)
        : null;
    }
    return written.kind === "contextual" ? row(occurrence.href, null, null, null, first) : null;
  }
  const ref = parseLinkRef(occurrence.ref);
  if (!ref || ref.kind === "folder") return null;
  const address = written.kind === "internal" ? written.uri : null;
  if (ref.kind === "doc")
    return row(`doc:${ref.documentId}`, ref.documentId as DocumentId, null, address, first);
  const suffix = ref.targetDocumentId ? `:${ref.targetDocumentId}` : "";
  return row(`ahead:${ref.aheadId}${suffix}`, null, ref.aheadId, address, first);
}

function row(
  linkKey: string,
  targetDocumentId: DocumentId | null,
  aheadId: string | null,
  address: string | null,
  first: boolean,
): DocumentLinkRow {
  return { linkKey, targetDocumentId, aheadId, address, occurrences: 1, first };
}
