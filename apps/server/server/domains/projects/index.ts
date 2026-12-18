export { ensurePersonalSpace } from "../../shared/personal-space.js";
export {
  createDrizzleProjectBootstrapRepository,
  type ProjectBootstrapRepository,
} from "./adapters/drizzle-project-bootstrap.js";
export { createDrizzleSpaceSharing } from "./adapters/drizzle-space-sharing.js";
export { createDrizzleProjectWorkAuthorityResolver } from "./adapters/drizzle-work-authority.js";
export { createDrizzleWorkPurger } from "./adapters/drizzle-work-purge.js";
export { createDrizzleProjectRepository } from "./adapters/project-repository/drizzle.js";
export { createDrizzleUserRepository } from "./adapters/user-repository/drizzle.js";
export { createInMemoryUserRepository } from "./adapters/user-repository/in-memory.js";
export {
  createWorkProjectionMutation,
  type WorkProjectionMutation,
  type WorkWriteOptions,
  type WorkWriteSet,
} from "./adapters/work-projection-mutation.js";
export { createDrizzleWorkRepository as createDrizzleProjectWorkRepository } from "./adapters/work-repository/drizzle.js";
export { createInMemoryWorkRepository } from "./adapters/work-repository/in-memory.js";
export {
  appendSpaceOnboardingSection,
  type CompleteOnboardingDeps,
  type CompleteOnboardingInput,
  type CompleteOnboardingResult,
  completeOnboarding,
  onboardingTemplateFor,
  renderAboutMeSection,
  renderSpaceOnboardingSection,
  titleFromOnboardingIdea,
  upsertAboutMeSection,
} from "./complete-onboarding.js";
export {
  type CreateProjectDeps,
  type CreateProjectWithTemplateInput,
  createProject,
  type SeededTemplateFile,
  seedProjectTemplate,
  type TemplateSeedDeps,
  TemplateSeedError,
} from "./create-project.js";
export { createWork } from "./create-work.js";
export { restoreWork, softDeleteWork } from "./delete-work.js";
export {
  type ProjectWorkAuthorityResolver,
  resolvedWorkAuthority,
} from "./domain/work-authority.js";
export { listWorkCatalog } from "./list-work-catalog.js";
export type {
  CreateProjectInput,
  ListProjectsOptions,
  ProjectRepository,
} from "./ports/project-repository.js";
export {
  AccountLinkConflictError,
  type EnsureUserInput,
  type ProvisionedUser,
  type UserRepository,
} from "./ports/user-repository.js";
export type { WorkDraftDisposal } from "./ports/work-draft-disposal.js";
export type { WorkDraftPendingCounts } from "./ports/work-draft-pending-counts.js";
export {
  type CreateWorkInput,
  type ListWorksOptions,
  type UpdateWorkInput,
  type WorkDeletion,
  WorkLockedError,
  type WorkRepository,
  type WorkRestoration,
} from "./ports/work-repository.js";
export {
  getSpaceRole,
  type RequireProjectOwnerOptions,
  requireProjectOwner,
  requireSpaceRole,
} from "./project-access.js";
export { hasSpaceRole } from "./space-role.js";
export {
  normalizeWorkUpdateInput,
  setWorkArchived,
  type UpdateWorkCommandInput,
  updateWorkTransition,
  WorkNameRequiredError,
  type WorkTransition,
} from "./update-work.js";
export { requireWorkOwner } from "./work-access.js";
