import type { DraftId } from "@meridian/contracts";
import type { DocumentId, UserId } from "@meridian/contracts/runtime";
import type { TreeView } from "../../tree/index.js";
import type { FileFacts, FileTarget } from "../domain/types.js";

export interface FileFactsRequest {
  target: FileTarget;
  accountId?: UserId;
  draftOwner?: DraftId;
}

export interface FileFactsPort {
  load(request: FileFactsRequest): Promise<FileFacts | null>;
  loadList(
    documentIds: readonly DocumentId[],
    draftOwner?: DraftId,
    draftViews?: ReadonlyMap<DocumentId, TreeView>,
  ): Promise<Map<DocumentId, FileFacts>>;
}
