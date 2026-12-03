import type {
  Project,
  ProjectCounts,
  ProjectTemplate,
  SpaceRole,
} from "@meridian/contracts/projects";
import type { ProjectId, UserId } from "@meridian/contracts/runtime";

export interface CreateProjectInput {
  id?: ProjectId;
  userId: UserId;
  title?: string;
  template?: ProjectTemplate;
  description?: string | null;
}

export interface ListProjectsOptions {
  search?: string;
}

export interface ProjectRepository {
  create(input: CreateProjectInput): Promise<Project>;
  findById(id: ProjectId): Promise<Project | null>;
  findForMember(
    id: string,
    userId: UserId,
    includeDeleted?: boolean,
  ): Promise<(Project & { role: SpaceRole }) | null>;
  listByUser(
    userId: UserId,
    opts?: ListProjectsOptions,
  ): Promise<Array<Project & ProjectCounts & { role: SpaceRole }>>;
  rename(id: ProjectId, title: string): Promise<Project>;
  softDelete(id: ProjectId): Promise<Project>;
  restore(id: ProjectId): Promise<Project>;
}
