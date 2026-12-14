import type {
  DocumentId,
  DraftId,
  FolderId,
  ProjectId,
  TreeListId,
  UserId,
  WorkId,
} from "../ids.js";
import type { Filetype, TrackedSchemaType } from "./filetype.js";
import type { DocumentFileType } from "./http-types.js";

export type CatalogScope =
  | { kind: "project"; projectId: ProjectId }
  | { kind: "user"; userId: UserId }
  | { kind: "work"; projectId: ProjectId; workId: WorkId }
  | { kind: "lineage"; projectId: ProjectId; rootThreadId: string }
  | { kind: "chat"; projectId: ProjectId; chatId: string };

export type CatalogFolderEntry = {
  kind: "folder";
  locationVersion?: string;
  entryId: FolderId;
  scope: CatalogScope;
  sourceId: TreeListId;
  parentId: TreeListId | FolderId;
  name: string;
  path: readonly string[];
  uri: string;
  hasChildren: boolean;
  rank?: string | null;
  navigationOnly?: true;
};

type CatalogFileEntryBase = {
  kind: "file";
  locationVersion?: string;
  entryId: DocumentId;
  scope: CatalogScope;
  sourceId: TreeListId;
  parentId: TreeListId | FolderId;
  name: string;
  path: readonly string[];
  uri: string;
  provisionalName: boolean;
  rank?: string | null;
  joinedFrom?: readonly DocumentId[];
  upload?: { attachedAt: string; used: boolean; intakeId: string; locationRevision: string };
};

export type CatalogFileClassification = { extension: string } & (
  | {
      editable: true;
      filetype: Filetype;
      schemaType: TrackedSchemaType;
      fileType?: never;
      mimeType?: never;
    }
  | {
      editable: false;
      disposition: "binary";
      fileType: DocumentFileType;
      mimeType: string | null;
      filetype?: never;
      schemaType?: never;
    }
  | {
      editable: false;
      disposition: "custom";
      fileType: DocumentFileType;
      mimeType: string | null;
      filetype: Filetype;
      schemaType?: never;
    }
);

export type CatalogFileEntry = CatalogFileEntryBase & CatalogFileClassification;

export type DraftHint = {
  type: "draft-hint";
  projectId: ProjectId;
  draft: DraftId;
};

export type ProjectChatsHint = {
  type: "project-chats-hint";
  projectId: ProjectId;
  removedChatIds?: string[];
  threadSetupChanged?: string;
  recheckTabs?: true;
};

export type AgentFilesHint = { type: "agent-files-hint"; projectId: ProjectId };

export type McpConnectionsHint = { type: "mcp-connections-hint"; projectId: ProjectId };

export type CommentsHint = { type: "comments-hint"; projectId: ProjectId; draft?: DraftId };

/**
 * A note's text changed (with `note`: patch that note's chapter link) or a document's derived
 * prose links changed (without `note`: refresh the Space-wide note-links list).
 */
export type NotesHint = {
  type: "notes-hint";
  projectId: ProjectId;
  note?: DocumentId;
  draft?: DraftId;
};

export type CatalogChannelMessage =
  | DraftHint
  | ProjectChatsHint
  | ChatUploadsHint
  | AgentFilesHint
  | McpConnectionsHint
  | CommentsHint
  | NotesHint;

export type ChatUploadsHint = { type: "chat-uploads-hint"; projectId: string };
