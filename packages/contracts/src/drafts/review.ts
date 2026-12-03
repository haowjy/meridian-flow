import type { Settlement } from "../commands/index.js";
import type { DraftId, DraftItemKey, ProjectId, ThreadId, UserId } from "../ids.js";
import type { ContextOperationReceipt } from "../protocol/context-operation.js";
import type { ProjectContextTreeScheme } from "../protocol/http-types.js";
import type { ReversalOutcome } from "../protocol/write-reversal.js";
import type { JsonObject, JsonValue, ToolContentPart } from "../threads/index.js";

export type TreeSaw = {
  list: string;
  vector: string;
} | null;

export type StoredDocumentCommandResult =
  | ModelEditCommandResult
  | ReverseTurnCommandResult
  | CopyCommandResult
  | import("./press.js").PressResult
  | import("./press.js").PressUndoResult;

export type ReverseTurnCommandResult = {
  status: "reversed";
  outcome: ReversalOutcome;
};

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

export type DraftListScope = {
  listId: string;
  scope: "space" | "attached" | "home";
  targetSpaceId: string | null;
  pendingDocumentCount: number;
  pendingFolderCount: number;
  canApply: boolean;
  canDiscard: boolean;
  saw: TreeSaw;
};

export interface DraftItem {
  listId: string;
  draftId: DraftId;
  itemKey: DraftItemKey;
  documentId: string;
  pending: boolean;
  liveVersion: string | null;
  changeCount: number;
  origin: "created" | "edited";
  isNew: boolean;
  binary: boolean;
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
  label: string | null;
  tree: { movedTo: { scheme: ProjectContextTreeScheme; path: string } } | { deleted: true } | null;
}

export interface DocumentDraftHintsResponse {
  items: DocumentDraftHint[];
}

export interface DraftItemsResponse {
  items: DraftItem[];
  folders: { id: string; listId: string }[];
  lists: DraftListScope[];
  saw: TreeSaw;
}

export type ModelEditOutcome =
  | { status: "done" | "refused"; result: ModelEditCommandResult }
  | { status: "never" };
