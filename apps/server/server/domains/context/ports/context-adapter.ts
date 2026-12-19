import type { FileArrival, InvalidOperationReason } from "@meridian/contracts/protocol";
import type { OwnerFate } from "../../../shared/chat-drafts.js";
import type { Result } from "../../../shared/result.js";
import type { ContextCopyAdapter } from "./context-copy.js";
import type {
  AddressOptions,
  ContextBinaryWriteResult,
  ContextCreateTrackedDocumentResult,
  ContextEnsureTrackedDocumentResult,
  ContextListEntry,
  ContextListOptions,
  ContextOverwriteOptions,
  ContextReadResult,
  ContextScheme,
  ContextWriteBinaryOptions,
  ContextWriteOptions,
  ContextWriteResult,
  FileRef,
  GrepFile,
  GrepQuery,
  WriteProvenance,
} from "./context-port.js";

export type ContextEnsureTrackedOptions = ContextWriteOptions & {
  /**
   * How a new document's content arrived; decides its kind and name (`fileKindOf`). A program's
   * address (`program`, `upload`) finds an existing file by its exact name only.
   */
  arrival?: FileArrival;
  /** When true, merge by name only into an existing node of the same kind; otherwise create a twin. */
  mergeSameKind?: boolean;
  /**
   * The folder node the path's folders mean, as the names the model was shown resolved them: the
   * document goes in it, standing or in Trash (where it brings the folder back), instead of in
   * the folder those names find now.
   */
  into?: string;
  /** Keeps a newly created document's receipt in the same transaction as its tree placement. */
  recordCreate?: (created: CreatedDocument & { path: string }) => Promise<void>;
};

export type CreatedDocument = {
  documentId: import("@meridian/contracts").DocumentId;
  record: string;
  folders: readonly { record: string; node: string }[];
  draftId?: import("@meridian/contracts").DraftId;
};

/** A stored file's bytes landed: a new node, or new bytes on the node `documentId` named. */
export type WrittenBinary = CreatedDocument & { op: "create" | "replace" };

export type ContextWriteBinaryAdapterOptions = ContextWriteBinaryOptions & {
  /** Keeps the write's receipt in the same transaction as its tree record. */
  recordWrite?: (written: WrittenBinary & { path: string }) => Promise<void>;
};

export type ContextWriteBinaryPortOptions = ContextWriteBinaryOptions & {
  recordWrite?: (written: WrittenBinary & { uri: string }) => Promise<void>;
};

export type ContextEnsureTrackedPortOptions = Omit<ContextEnsureTrackedOptions, "recordCreate"> & {
  recordCreate?: (created: CreatedDocument & { uri: string }) => Promise<void>;
};

export type SchemeCapabilities = {
  readonly writable: boolean;
  readonly searchable: boolean;
};

const CONTEXT_SCHEME_CAPABILITIES = {
  space: { writable: true, searchable: true },
  home: { writable: true, searchable: true },
  scratch: { writable: true, searchable: true },
  uploads: { writable: false, searchable: true },
} as const satisfies Readonly<Record<ContextScheme, SchemeCapabilities>>;

export function schemeCapabilities(scheme: ContextScheme): SchemeCapabilities {
  return CONTEXT_SCHEME_CAPABILITIES[scheme];
}

/**
 * A fault raised by an adapter. Unlike {@link ContextError} it carries no
 * `uri` — the router owns the canonical URI and enriches the fault into a
 * {@link ContextError} at the boundary.
 *
 * Not-found on read is modelled as `Ok(null)`, not a fault.
 */
export type AdapterFault =
  | { code: "invalid_name"; message: string }
  | { code: "not_found" }
  | { code: "destination_missing" }
  | { code: "permission_denied" }
  | { code: "conflict" }
  | { code: "invalid_operation"; message?: string; reason?: InvalidOperationReason }
  | { code: "io_error"; message: string };

export type AdapterFileEntry = ContextListEntry extends infer T
  ? T extends ContextListEntry
    ? Omit<T, "uri" | "readonly"> & { path: string }
    : never
  : never;

export type AdapterFileRef = FileRef extends infer T
  ? T extends FileRef
    ? Omit<T, "uri" | "readonly"> & { path: string }
    : never
  : never;

export type AdapterGrepFile = Omit<GrepFile, "uri"> & { path: string };
export type AdapterGrepResult = {
  files: AdapterGrepFile[];
  totalFiles: number;
  exact: boolean;
  stopped?: true;
};
export type AdapterContextReadResult = Omit<ContextReadResult, "uri">;
export type AdapterContextWriteResult = Omit<ContextWriteResult, "uri"> & { path: string | null };

/**
 * A create's answer from the adapter: the source-relative path it landed at, which the router
 * spells as the URI (a twin's leaf carries its `~id`, so it is not always the path asked for).
 */
export type Landed<T> = Omit<T, "uri"> & { path: string };

export type AdapterLocatedDocument = { documentId: string; path: string; name: string };

export type TreeScope = {
  list: string;
  writer: import("@meridian/project-tree").TreeWriter;
  view: import("@meridian/project-tree").View;
  actor: import("@meridian/project-tree").Actor;
  root: string;
};

export type TreeCommandInput<T> = {
  origin?: WriteProvenance;
  drafted?: boolean;
  checkClosedOwners?: boolean;
  /** A refused result stores nothing of what `make` wrote. */
  make: (scope: TreeScope, ownerFate: OwnerFate) => { result: T; refused?: boolean };
  afterWrite?: (result: T, scope: Pick<TreeScope, "view">) => Promise<void>;
};

export type TreeReadInput<T> = {
  version?: "draft" | "live";
  read: (scope: Pick<TreeScope, "list" | "writer" | "root" | "view">) => T;
};

export interface ContextTreeAdapter {
  sourceId(): Promise<string>;
  /**
   * One command on this source's tree, in the command transaction: live, or (`drafted`) in the
   * Work's draft. `make` decides under the list owner's write key
   * and returns what it made; `afterWrite` runs inside the transaction once the records exist,
   * so the model's receipt commits with them.
   */
  command<T>(input: TreeCommandInput<T>): Promise<Result<T, AdapterFault>>;
  read<T>(input: TreeReadInput<T>): Promise<Result<T, AdapterFault>>;
}

export interface ContextSchemeAdapter {
  readonly name: string;
  readonly mountedMode?: "read" | "edit";
  readonly projectId?: string;
  readonly capabilities: SchemeCapabilities;
  readonly tree?: ContextTreeAdapter;
  readonly copy?: ContextCopyAdapter;
  readonly copySource?: Pick<ContextCopyAdapter, "snapshotSource">;

  stat(
    path: string,
    options?: AddressOptions,
  ): Promise<Result<AdapterFileRef | null, AdapterFault>>;
  read(
    path: string,
    options?: AddressOptions,
  ): Promise<Result<AdapterContextReadResult | null, AdapterFault>>;
  write(
    path: string,
    content: string,
    options?: ContextOverwriteOptions,
  ): Promise<Result<AdapterContextWriteResult, AdapterFault>>;
  createTrackedDocument(
    path: string,
    markdown: string,
    options?: ContextWriteOptions,
  ): Promise<Result<Landed<ContextCreateTrackedDocumentResult>, AdapterFault>>;
  locateDocument(documentId: string): Promise<Result<AdapterLocatedDocument | null, AdapterFault>>;
  ensureTrackedDocument(
    path: string,
    options?: ContextEnsureTrackedOptions,
  ): Promise<Result<Landed<ContextEnsureTrackedDocumentResult>, AdapterFault>>;
  writeBinary(
    path: string,
    options: ContextWriteBinaryAdapterOptions,
  ): Promise<Result<Landed<ContextBinaryWriteResult>, AdapterFault>>;
  list(
    path: string,
    options?: ContextListOptions,
  ): Promise<Result<AdapterFileEntry[], AdapterFault>>;
  grep(query: GrepQuery): Promise<Result<AdapterGrepResult, AdapterFault>>;
  /** Every file in the source in one read, comment sidecars left out (sources with a tree). */
  listFiles?(): Promise<Result<AdapterFileRef[], AdapterFault>>;
}
