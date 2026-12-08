import type { DocumentLinkScope } from "@meridian/markup";
import type { PassageQuote } from "@meridian/markup/comments";
import type { HolderLinkScope } from "@meridian/markup/links";

export interface ExportDocumentReader {
  readForExport(
    documentId: string,
    scope: (links: HolderLinkScope) => DocumentLinkScope,
  ): Promise<
    | {
        ok: true;
        value: string;
        commentQuotes?: ReadonlyMap<string, PassageQuote>;
        chapterRef?: string | null;
      }
    | { ok: false }
  >;
}
