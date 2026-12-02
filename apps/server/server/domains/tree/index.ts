export {
  type ChatUploadRow,
  chatUploadUri,
  loadChatUploadRows,
} from "./adapters/chat-upload-rows.js";
export {
  type CatalogFileRow,
  mapAuthoritativeFile,
  sourceAuthority,
} from "./adapters/context-file-entry.js";
export {
  createDrizzleDocumentAddressStore,
  resolveCanonicalAddress,
  resolveCanonicalPath,
  sameCoordinates,
  UnresolvableAddressError,
} from "./adapters/document-address.js";
export { treeListOfSource } from "./adapters/tree-list-facts.js";
export { NodeIdRefusedError } from "./adapters/tree-list-rows.js";
export {
  type CopiedFrom,
  type DocumentCreationMetadata,
  documentMetadataFacts,
} from "./document-metadata.js";
export {
  createDocumentLastAddress,
  createDocumentUriResolver,
  type DocumentLastAddress,
} from "./document-uri-resolver.js";
export { createDrizzleDocumentTrash } from "./drizzle-document-trash.js";
export { livingDocumentSql } from "./living-document.js";
export { pendingDocuments, pendingFolders } from "./pending-documents.js";
export type { DocumentAddressResolver, DocumentAddressStore } from "./ports/document-address.js";
export type { DocumentRemovals } from "./ports/document-removal.js";
export type { DocumentPurgeDisposal, DocumentTrash } from "./ports/document-trash.js";
export {
  type AheadHolder,
  type AheadRecoveryPage,
  type AheadRecoveryProgress,
  type AheadRecoveryScope,
  type AheadRegistration,
  type DraftLinkChange,
  type LinkAheadRegistry,
  UnregistrableAheadRefError,
} from "./ports/link-ahead-registry.js";
export {
  type ListWriter,
  type TreeList,
  type TreeListStore,
  type TreeOwner,
  TreeRefusal,
  writeKeysForLists,
} from "./ports/tree-list-store.js";
export { type DocumentContentEnd, releaseDocumentContent } from "./release-document-content.js";
export { retentionHolds } from "./retention-holds.js";
export {
  type ScratchLineage,
  type ScratchLineages,
  type ScratchOwner,
  scratchOwnerFor,
} from "./scratch-owner.js";
export {
  ownedByRequest,
  ownedByRequestSql,
  ownerColumns,
  ownerFrom,
  sameOwner,
  sourceOwnerProjectId,
} from "./source-owner.js";
export {
  type DocumentAddressSelection,
  type DocumentCoordinates,
  type FolderLink,
  loadDocumentAddresses,
  loadDocumentPlacement,
  loadDocumentPlacements,
  loadFolderAddresses,
  loadFolderChains,
  placedNodesSql,
  presentSourceId,
} from "./tree-addresses.js";
export {
  answerOf,
  type ClosedSource,
  closedAnswer,
  OPEN_TREE,
  readTreeJudge,
  readTreePreviewJudge,
  sourcesNamedBy,
  type TreeJudge,
} from "./tree-owners.js";
export {
  createTreeReader,
  type DocumentLineage,
  type IdentityStatus,
  LIVE_TREE,
  type PathQuery,
  type PathResolution,
  type TreeReader,
  type TreeView,
  type VisibleDocument,
  visibleDocumentFields,
  visibleDocuments,
  visibleFolders,
} from "./tree-view.js";
