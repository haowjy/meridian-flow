export { createAgentLevelFiles } from "./adapters/agent-level-files.js";
export { createDrizzleChatUploadsOwners } from "./adapters/chat-uploads-owners.js";
export { ContextFS } from "./adapters/context-fs/context-fs.js";
export { DrizzleContextDocumentStore } from "./adapters/context-fs/drizzle-store.js";
export { fileRefOfVisible } from "./adapters/context-fs/file-ref.js";
export { createDrizzleDocumentLinkHistory } from "./adapters/document-link-history.js";
export { createDrizzleDocumentLinkScopes } from "./adapters/document-link-scope.js";
export { createDrizzleContextImportReveal } from "./adapters/drizzle-import-reveal.js";
export { createDrizzleLinkAheadRegistry } from "./adapters/drizzle-link-ahead-registry.js";
export {
  createDrizzleLineageScratchLifecycle,
  type LineageScratchLifecycle,
} from "./adapters/lineage-scratch-lifecycle.js";
export {
  classifyAuthoritativeIdentity,
  createDrizzleProjectContextAvailability,
} from "./adapters/project-context-availability.js";
export { createDrizzleScratchLineages } from "./adapters/scratch-lineages.js";
export {
  createSpaceInstructionsReader,
  formatFolderInstructionsUpdate,
  type InstructionTarget,
  type LoadedSpaceInstruction,
  type SpaceInstructionsReader,
  stripAttachedInstructions,
  withoutAttachedInstructions,
} from "./adapters/space-instructions.js";
export { exportFilename, joinPath, splitPath } from "./context/paths.js";
export { createContextPortRouter } from "./context/router.js";
export {
  invalidAddress,
  sourceRootOf,
} from "./context/uri.js";
export { createProjectContextDocumentStore } from "./context-document-store.js";
export {
  contextPortForProjectAuthorities,
  contextPortForProjectBrowse,
  contextPortForThread,
  resolveThreadContext,
} from "./context-port-resolution.js";
export { createDocumentAddressResolver } from "./document-address.js";
export { createDocumentLinkResolver } from "./document-link-resolution.js";
export { createDocumentReadHints } from "./document-read-hints.js";
export { createDocumentRevisions } from "./document-revisions.js";
export { createExtractToSpace } from "./extract-to-space.js";
export * from "./figures/index.js";
export { type AddressGlob, compileAddressGlob } from "./grep/address-glob.js";
export { compileGrep, type GrepMatcher } from "./grep/matcher.js";
export { createNoteLinks, type NoteLinks } from "./note-links.js";
export {
  type ChatFileAddresses,
  createOwnerLookup,
  type OwnerLookup,
  unknownWorkMessage,
} from "./owner-lookup.js";
export type {
  AdapterFault,
  AdapterFileEntry,
  AdapterFileRef,
  AdapterGrepFile,
  AdapterGrepResult,
  ContextSchemeAdapter,
  SchemeCapabilities,
} from "./ports/context-adapter.js";
export { schemeCapabilities } from "./ports/context-adapter.js";
export type {
  ContextDocumentStore,
  ContextFolder,
} from "./ports/context-document-store.js";
export type { ContextImportDestinationLookup } from "./ports/context-import-destination.js";
export type {
  ContextImportDestination,
  ContextImportLinkCandidate,
  ContextImportRead,
} from "./ports/context-import-read.js";
export type {
  ContextImportReveal,
  ImportRevealNode,
} from "./ports/context-import-reveal.js";
export type {
  BinaryFileEntry,
  BinaryFileRef,
  ContextCopyRequest,
  ContextEnsureTrackedDocumentResult,
  ContextError,
  ContextFileEntry,
  ContextListEntry,
  ContextListing,
  ContextListOptions,
  ContextPort,
  ContextReadResult,
  ContextScheme,
  ContextWriteBinaryOptions,
  ContextWriteOptions,
  ContextWriteResult,
  CopySourceView,
  DirectoryEntry,
  EditableFileEntry,
  FileEntry,
  FileRef,
  GrepFile,
  GrepMode,
  GrepPassage,
  GrepQuery,
  GrepResult,
  ProjectContextFsScheme,
  TrackedFileRef,
  WorkScopedContextFsScheme,
  WriteProvenance,
} from "./ports/context-port.js";
export type {
  DocumentLinkResolver,
  ResolveDocumentLinkInput,
  ResolvedDocumentLink,
} from "./ports/document-link-resolver.js";
export type { DocumentRevisions } from "./ports/document-revisions.js";
export type {
  HeldContextNode,
  ProjectContextAvailabilityPort,
} from "./ports/project-context-availability.js";
export type { ProjectHint, ProjectHintPort, ProjectWakePort } from "./ports/project-hints.js";
export {
  createProjectHints,
  createProjectWakeHub,
  type ProjectWakeHub,
} from "./project-wake-hub.js";
export { createSpaceMounts } from "./space-mounts.js";
export { createDrizzleContextImportDestinationLookup } from "./tree-commands/import-destination.js";
export { createDrizzleContextImportRead } from "./tree-commands/import-read.js";
export {
  createProductionUnifiedContextPortFactory,
  type UnifiedContextPortFactory,
} from "./unified-context-port-factory.js";
export * from "./uploads/index.js";
