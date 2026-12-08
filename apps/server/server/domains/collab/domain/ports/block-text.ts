import type { DraftId, TreeListId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { JsonValue } from "@meridian/contracts/threads";
import type { TreeView } from "../../../tree/index.js";

export type DocumentPropertiesMap = Record<string, JsonValue>;

export type FreshCommentSummary = {
  id: DocumentId;
  ownerId: DocumentId | null;
  properties: DocumentPropertiesMap | null;
};

export type CommentSummariesResult = {
  fresh: FreshCommentSummary[];
  staleIds: DocumentId[];
};

export type BlockText = {
  grepTexts(ids: DocumentId[], reader: { draft: DraftId | null }): Promise<Map<DocumentId, string>>;
  wordCounts(ids: DocumentId[]): Promise<Map<DocumentId, number>>;
  commentSummaries(input: {
    listId: TreeListId;
    view: TreeView;
    ownerIds?: readonly DocumentId[];
  }): Promise<CommentSummariesResult>;
};
