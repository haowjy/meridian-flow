import type { DocumentLinkScope } from "@meridian/markup";
import type { HolderLinkScope } from "@meridian/markup/links";

export interface ExportedCommentQuote {
  quote: string;
  prefix?: string;
  suffix?: string;
  quoteLength?: number;
}

export interface ExportDocumentReader {
  readForExport(
    documentId: string,
    scope: (links: HolderLinkScope) => DocumentLinkScope,
  ): Promise<
    | { ok: true; value: string; commentQuotes?: ReadonlyMap<string, ExportedCommentQuote> }
    | { ok: false }
  >;
}
