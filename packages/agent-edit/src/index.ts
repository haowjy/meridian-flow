export { splitDocumentFile } from "./document-address.js";
export { bodyRange, destinationFreeBlocks, grepBlockText } from "./model/grep-text.js";
export { markdownPlainText, markdownTextView } from "./model/markdown-text-view.js";
export type { DocumentProjection, ProjectedBlock } from "./model/types.js";
export {
  markdownSections,
  normalizeRequestedSlug,
  sectionNotFoundMessage,
} from "./resolver/heading-sections.js";
export type {
  DeleteToolInput,
  DocumentCommandName,
  DocumentToolCommand,
  DocumentVersion,
  EditItem,
  EditToolInput,
  MoveToolInput,
  NamespaceCommandName,
  ReadCommand,
  ReadToolInput,
  UndoToolInput,
  WriteCommand,
  WriteCommandName,
  WriteFileToolInput,
} from "./tool/command-schema.js";
export {
  applyToolInputAliases,
  DeleteToolInputSchema,
  DOCUMENT_NAMES_DESCRIPTION,
  DocumentVersionSchema,
  editToolInputSchema,
  MoveToolInputSchema,
  ReadCommandSchema,
  ReadToolInputParser,
  readToolInputSchema,
  toDeleteCommand,
  toEditCommand,
  toMoveCommand,
  toReadCommand,
  toUndoCommand,
  toWriteCommand,
  UndoToolInputSchema,
  WRITE_COMMAND_NAMES,
  WriteCommandSchema,
  WriteFileToolInputSchema,
  writeCommandName,
} from "./tool/command-schema.js";
export { DOCUMENT_NOT_FOUND_MESSAGE } from "./tool/internal-result.js";
export type {
  AgentEditBlockGroup,
  AgentEditBlockItem,
  AgentEditConcurrentListing,
  AgentEditResultCommand,
  AgentEditResultV1,
} from "./tool/model-result.js";
export {
  AGENT_EDIT_RESULT_SCHEMA,
  type AgentEditTreeFacts,
  isAgentEditResultEnvelope,
  modelResult,
} from "./tool/model-result.js";
export { readStaticMarkdown } from "./tool/read-static.js";
export { removedFile, removerName, survivingDraftNotice } from "./tool/removal-copy.js";
export {
  agentEditResultSummary,
  type ResultFormatPolicy,
  renderAgentEditResult,
} from "./tool/result-text.js";
export type {
  MutationActor,
  UnexpectedWriteErrorDetail,
  WriteContext,
  WriteErrorStatus,
  WriteOutcome,
  WriteStatus,
} from "./tool/types.js";
export type {
  BlockScope,
  DocumentView,
  DocumentViewDescriptions,
  ScopeRequest,
  ScopeResult,
} from "./view/document-view.js";
export { hashlineFixedView } from "./view/hashline-fixed-view.js";
export { hashlineView } from "./view/hashline-view.js";
export { numberedView } from "./view/numbered-view.js";
export { plainView } from "./view/plain-view.js";
export { documentViewForResult } from "./view/result-view.js";
