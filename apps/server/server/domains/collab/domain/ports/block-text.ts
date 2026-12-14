import type { DraftId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { JsonValue } from "@meridian/contracts/threads";
import type {
  ReadChapterLinkSummaries,
  ReadProseNoteLinks,
  TreeList,
} from "../../../tree/index.js";

export type BlockText = {
  grepTexts(ids: DocumentId[], reader: { draft: DraftId | null }): Promise<Map<DocumentId, string>>;
  wordCounts(ids: DocumentId[]): Promise<Map<DocumentId, number>>;
  properties(ids: DocumentId[]): Promise<Map<DocumentId, Record<string, JsonValue> | null>>;
  listProperties(
    list: TreeList,
  ): Promise<Array<{ id: DocumentId; properties: Record<string, JsonValue> }>>;
  chapterLinkSummaries: ReadChapterLinkSummaries;
  proseNoteLinks: ReadProseNoteLinks;
};
