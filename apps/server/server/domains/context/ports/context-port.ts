import type { ObserveCut } from "@meridian/agent-edit/integration";
import type { DraftId, LinkView } from "@meridian/contracts";
import type {
  ContextDestinationParent,
  ContextError,
  ContextSiblingPosition,
  CopyContextEntriesResult,
  DocumentFileType,
  Filetype,
  ProjectContextTreeScheme,
  TrackedSchemaType,
} from "@meridian/contracts/protocol";
import type { ImageDimensions } from "@meridian/contracts/threads";
import type { SpelledLinkFact } from "@meridian/markup/links";
import type { Result } from "../../../shared/result.js";
import type { DraftOwnerRef, FileDestination } from "../../file-policy/index.js";
import type { DocumentCreationMetadata } from "../../tree/index.js";
import type { AddressGlob } from "../grep/address-glob.js";
import type { GrepMatcher } from "../grep/matcher.js";
import type { TreeCommandInput, TreeReadInput } from "./context-adapter.js";
import type { ContextCommandDraft } from "./context-command-transaction.js";

export type { ContextError } from "@meridian/contracts/protocol";
export type ContextScheme = ProjectContextTreeScheme;

/**
 * How one thread reads every source through its port. Reads follow the
 * version that thread's writes change, per document, or the
 * live text, without draft changes, when `version` is `live`.
 */
export interface ThreadContextView {
  scratchOwner?: import("../../tree/index.js").ScratchOwner;
  uploadsOwner?: UploadsOwner;
  threadId: string;
  writeTarget: DraftOwnerRef | null;
  /**
   * Where every write of this port lands, when its caller already knows: a person's write, an
   * Undo, a tool call holding its grants. Absent, the chat's write target and each place's AI
   * access decide.
   */
  destination?: FileDestination;
  version?: "draft" | "live";
}

export interface UploadsOwner {
  chatId: string;
  chatRef: string | null;
}

export type ProjectContextFsScheme = Exclude<ProjectContextTreeScheme, "scratch" | "uploads">;

export type WorkScopedContextFsScheme = "scratch";

export interface ContextReadResult {
  uri: string;
  content: string;
  documentId?: string;
}

export interface ContextWriteResult {
  /** The landed path if the source in the request still owns this document. */
  uri?: string;
  documentId: string;
  markdown: string;
}

export interface ContextBinaryWriteResult {
  uri: string;
  documentId: string;
  placement: "live" | "draft";
}

export interface ContextEnsureTrackedDocumentResult {
  uri: string;
  documentId: string;
  created: boolean;
}

export interface ContextCreateTrackedDocumentResult {
  uri: string;
  documentId: string;
}

interface BaseListEntry {
  uri: string;
  title?: string | null;
  archived?: boolean;
  documentId?: string;
  folderId?: string;
  sizeBytes?: number;
  updatedAt?: string;
  readonly?: boolean;
  provisionalName?: boolean;
}

export type EditableFileEntry = BaseListEntry & {
  kind: "file";
  editable: true;
  filetype: Filetype;
  schemaType: TrackedSchemaType;
  /** Words as the current derivation counted them; set only when {@link ContextListOptions.wordCounts} asks and the derivation is current. */
  wordCount?: number;
};

export type BinaryFileEntry = BaseListEntry & {
  kind: "file";
  editable: false;
  fileType: DocumentFileType;
  mimeType: string;
  storageUrl?: string;
};

export type DirectoryEntry = BaseListEntry & { kind: "directory" };

export type ContextFileEntry = EditableFileEntry | BinaryFileEntry;
export type ContextListEntry = DirectoryEntry | ContextFileEntry;
export type FileEntry = ContextListEntry;

export interface ContextListing {
  uri: string | null;
  entries: ContextListEntry[];
}

export interface ContextListOptions {
  wordCounts?: boolean;
}

interface BaseFileRef {
  uri: string;
  documentId?: string;
  sizeBytes?: number;
  updatedAt?: string;
  readonly?: boolean;
}

export interface TrackedFileRef extends BaseFileRef {
  kind: "tracked";
  filetype: Filetype;
  schemaType: TrackedSchemaType;
}

export interface BinaryFileRef extends BaseFileRef {
  kind: "binary";
  fileType: DocumentFileType;
  extension: string;
  storageUrl: string;
  mimeType: string;
  hasPreview?: boolean;
}

export type FileRef = TrackedFileRef | BinaryFileRef;

export interface GrepPassage {
  excerpt: string;
  blockId?: string;
  blockHash?: string;
  anchor?: { start: number; end: number };
  term?: string;
}

export interface GrepShowing {
  holderUri: string;
  view: LinkView;
  passages: readonly (readonly SpelledLinkFact[])[];
}

export interface GrepFile {
  observe?: ObserveCut;
  documentId: string;
  revision: string | null;
  uri: string;
  readonly: boolean;
  matches: GrepPassage[];
  matchCount?: number;
  shown?: GrepShowing;
}

export type GrepMode = "content" | "files_with_matches" | "count";

export interface GrepQuery {
  matcher: GrepMatcher;
  path?: string;
  glob?: AddressGlob;
  mode: GrepMode;
  headLimit: number;
  signal: AbortSignal;
  /**
   * The documents the caller may read, asked before anything is matched or counted, each with
   * the destination its access reads from: the text is read there, not where its source's
   * scheme would send it (a moved document's content source is not its address's).
   */
  readable(
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, { level: "read" | "edit"; destination: FileDestination }>>;
}

export interface GrepResult {
  files: GrepFile[];
  totalFiles: number;
  exact: boolean;
  stopped?: true;
}

export type CopySourceView = { kind: "live" } | { kind: "draft"; draft: DraftId };

export interface ContextCopyPlanRequest {
  sources: readonly {
    uri: string;
    view?: CopySourceView;
    expected: { kind: "file" | "folder"; nodeId: string };
    copyId?: string;
  }[];
  destinationUri: string;
  destinationDraft?: ContextCommandDraft;
  destinationParent?: ContextDestinationParent;
  position?: ContextSiblingPosition;
  authorizeDestination?: (uri: string) => Promise<boolean>;
}

export interface ContextCopyRequest extends ContextCopyPlanRequest {
  operationId: string;
}

export interface PreparedContextCopy {
  write(): Promise<Result<CopyContextEntriesResult, ContextError>>;
  release(): Promise<void>;
}

export type WriteProvenance =
  | { type: "agent"; agentSlug: string | null; threadId: string; turnId: string }
  | { type: "human"; userId: string; threadId?: string }
  | { type: "import"; userId: string; source: string; filename: string; sourceId?: string }
  | { type: "system" };

export interface ContextWriteOptions {
  origin?: WriteProvenance;
  documentId?: string;
  metadata?: DocumentCreationMetadata;
}

export type ContextOverwriteOptions = {
  origin?: Exclude<WriteProvenance, { type: "agent" }>;
  documentId?: string;
};

export type AddressOptions = { exact?: boolean };

export interface ContextWriteBinaryOptions extends ContextWriteOptions {
  fileType: DocumentFileType;
  storageUrl: string;
  mimeType: string;
  sizeBytes: number;
  hasPreview?: boolean;
  imageDimensions?: ImageDimensions | null;
  previewDimensions?: ImageDimensions | null;
  /** When true and no `documentId` is given, replace the stored file already at this name. */
  mergeSameKind?: boolean;
}

export interface ContextPort {
  copy(request: ContextCopyRequest): Promise<Result<CopyContextEntriesResult, ContextError>>;
  prepareCopy(request: ContextCopyPlanRequest): Promise<Result<PreparedContextCopy, ContextError>>;
  leftOutForMissingFolder(
    request: ContextCopyRequest,
  ): Promise<Result<CopyContextEntriesResult, ContextError>>;

  resolveFolderUri(
    uri: string,
    view?: CopySourceView,
  ): Promise<Result<{ uri: string }, ContextError>>;

  /**
   * `exact`: a program's address names a stored name only (`report` never reaches a chapter
   * `report.md`). Without it a typed name also reaches its chapter.
   */
  stat(uri: string, options?: AddressOptions): Promise<Result<FileRef, ContextError>>;

  read(uri: string, options?: AddressOptions): Promise<Result<ContextReadResult, ContextError>>;

  // Desired-state overwrite. Model writes go through modelEdits with their observation.
  write(
    uri: string,
    content: string,
    options?: ContextOverwriteOptions,
  ): Promise<Result<ContextWriteResult, ContextError>>;

  createTrackedDocument(
    uri: string,
    markdown: string,
    options?: ContextWriteOptions,
  ): Promise<Result<ContextCreateTrackedDocumentResult, ContextError>>;

  locate(
    documentId: string,
  ): Promise<Result<{ documentId: string; uri: string } | null, ContextError>>;

  ensureTrackedDocument(
    uri: string,
    options?: import("./context-adapter.js").ContextEnsureTrackedPortOptions,
  ): Promise<Result<ContextEnsureTrackedDocumentResult, ContextError>>;

  writeBinary(
    uri: string,
    options: import("./context-adapter.js").ContextWriteBinaryPortOptions,
  ): Promise<Result<ContextBinaryWriteResult, ContextError>>;

  treeCommand<T>(area: string, input: TreeCommandInput<T>): Promise<Result<T, ContextError>>;

  readTree<T>(area: string, input: TreeReadInput<T>): Promise<Result<T, ContextError>>;

  /**
   * Every file in the Space or source holding `area`, in one read: each at the view its path
   * reads (a Work's draft, or Live), comment sidecars left out.
   */
  listFiles(area: string): Promise<Result<FileRef[], ContextError>>;

  list(uri?: string, options?: ContextListOptions): Promise<Result<ContextListing, ContextError>>;

  grep(query: GrepQuery): Promise<Result<GrepResult, ContextError>>;
}
