import type { Settlement } from "../commands/index.js";
import type { DraftId, DraftItemKey, ProjectId, ThreadId, UserId } from "../ids.js";
import type { ContextOperationReceipt } from "../protocol/context-operation.js";
import type { Filetype } from "../protocol/filetype.js";
import type { ProjectContextTreeScheme } from "../protocol/http-types.js";
import type { JsonObject, JsonValue, ToolContentPart } from "../threads/index.js";
import type { DraftCounts } from "./work-drafts.js";

export type StoredDocumentCommandResult =
  | ModelEditCommandResult
  | CopyCommandResult
  | import("./press.js").PressResult
  | import("./press.js").PressUndoResult;

export type CopyCommandResult = {
  status: "copied";
  receipt: ContextOperationReceipt;
  settled?: Settlement[];
};

export type ModelEditToolResult = {
  toolCallId: string;
  content: ToolContentPart[];
  result: JsonValue;
  isError?: boolean;
  metadata?: JsonObject;
};

export type ModelEditKey = {
  threadId: ThreadId;
  responseId: string;
  toolCallId: string;
  accountId: UserId;
  projectId: ProjectId;
};

export type ModelEditCommandResult = {
  status: "edited" | "returned" | "refused";
  toolResult: ModelEditToolResult;
  settled?: Settlement[];
};

export type DraftListScope = DraftCounts & {
  listId: string;
  scope: "space" | "attached";
  targetSpaceId: ProjectId;
  canApply: boolean;
  canDiscard: boolean;
};

export interface DraftItem {
  listId: string;
  draftId: DraftId;
  itemKey: DraftItemKey;
  documentId: string;
  pending: boolean;
  changeCount: number;
  origin: "created" | "edited";
  isNew: boolean;
  binary: boolean;
  filetype?: Filetype;
  wholeItem: boolean;
  documentName: string | null;
  contextLocation: { scheme: ProjectContextTreeScheme; path: string } | null;
  tree: {
    movedFrom?: { scheme: ProjectContextTreeScheme; path: string };
    deleted?: true;
  } | null;
  actorThreads: { threadId: string; title: string | null }[];
  unattributed: boolean;
  updatedAt: string;
}

export interface DocumentDraftHint {
  draftId: DraftId;
  itemKey: DraftItemKey;
  workId: string;
  /** The Work's name; a Work holds several drafts, so `draftName` says which one. */
  workName: string;
  draftName: string;
  tree: { movedTo: { scheme: ProjectContextTreeScheme; path: string } } | { deleted: true } | null;
}

export interface DocumentDraftHintsResponse {
  items: DocumentDraftHint[];
}

export interface DraftItemsResponse {
  workId?: string | null;
  items: DraftItem[];
  folders: { id: string; listId: string }[];
  lists: DraftListScope[];
}

export type ModelEditOutcome =
  | { status: "done" | "refused"; result: ModelEditCommandResult }
  | { status: "never" };
