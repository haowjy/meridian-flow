export { createDrizzleFileFacts } from "./adapters/drizzle-file-facts.js";
export {
  createLocalFileAccessChanges,
  createPgFileAccessChanges,
  type PgFileAccessChanges,
} from "./adapters/file-access-changes.js";
export { createSpaceMemberGrants } from "./adapters/space-member-grants.js";
export { createAllowAllFileAccess } from "./allow-all-file-access.js";
export { skillLevel, sourceDestination } from "./domain/policy.js";
export {
  type AgentChain,
  type AgentLink,
  agentDraftOwner,
  type DraftOwnerRef,
  type FileAccessDenial,
  type FileAccessDenied,
  type FileDestination,
  type FileFacts,
  type FileGrant,
  type FileNeed,
  type FileTarget,
  isFileAccessDenied,
  type Principal,
  type SkillFacts,
  targetDocumentId,
} from "./domain/types.js";
export { type EditAdmissionResult, runEditAdmission } from "./edit-admission.js";
export { FileEditRefusedError, runWithEditGrants } from "./edit-confirmation.js";
export {
  createFileAccess,
  type FileAccess,
} from "./file-access.js";
export {
  documentAccessKey,
  draftAccessKey,
  type FileAccessChange,
  type FileAccessChanges,
  fileAccessChangeKey,
  memberAccessKey,
  mountAccessKey,
  ownerAccessKey,
  projectAccessKey,
} from "./ports/file-access-changes.js";
