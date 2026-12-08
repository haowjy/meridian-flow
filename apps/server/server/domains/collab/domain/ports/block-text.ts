import type { DraftId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { JsonValue } from "@meridian/contracts/threads";

export type DocumentPropertiesMap = Record<string, JsonValue>;

export type BlockText = {
  grepTexts(ids: DocumentId[], reader: { draft: DraftId | null }): Promise<Map<DocumentId, string>>;
  wordCounts(ids: DocumentId[]): Promise<Map<DocumentId, number>>;
  properties(
    ids: DocumentId[],
    reader: { draft: DraftId | null },
  ): Promise<Map<DocumentId, DocumentPropertiesMap | null>>;
};
