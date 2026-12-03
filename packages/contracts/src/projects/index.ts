import type { ProjectId, UserId } from "../ids.js";
import type { ProjectSettings } from "../jsonb.js";
import type { SpaceRole } from "./space-sharing.js";

export interface Project {
  id: ProjectId;
  userId: UserId;
  name: string;
  isPersonal: boolean;
  systemPrompt: string | null;
  settings: ProjectSettings;
  lastActivityAt: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export type ProjectDto = Omit<Project, "name" | "systemPrompt"> & {
  title: string;
  description: string | null;
};

export type ProjectCounts = {
  documentCount: number;
  wordCount: number;
};

export type ProjectListItem = ProjectDto & ProjectCounts & { role: SpaceRole };

export type ProjectAvailabilityCode = "project_deleted";

export interface ProjectAvailabilityDetails {
  authenticatedUserId: UserId;
}

export const PROJECT_TEMPLATES = {
  book: ["manuscript", "kb"],
  blank: [],
  world: ["characters", "places", "factions", "timeline", "rules"],
  blog: ["posts", "pages", "assets"],
  "web-game": ["scenes", "app", "assets"],
  roleplay: ["scenarios", "personas", "rules"],
  "video-series": ["episodes", "scripts", "storyboards", "assets"],
} as const;

export type ProjectTemplate = keyof typeof PROJECT_TEMPLATES;

export function isProjectTemplate(input: unknown): input is ProjectTemplate {
  return typeof input === "string" && Object.hasOwn(PROJECT_TEMPLATES, input);
}

export * from "./space-sharing.js";
