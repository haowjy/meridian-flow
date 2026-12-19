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
  /**
   * The Space's current slug, issued for its title; every older slug still resolves to it. Null
   * only on the app's optimistic Space before its create answers.
   */
  slug: string | null;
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

export type ProjectTemplateFile = { path: string; markdown: string };

export type ProjectTemplateContents = {
  folders: readonly string[];
  files: readonly ProjectTemplateFile[];
};

// What a new Space starts with. A Space-root AGENTS.md tells every Agent in the Space what it is;
// the writer can edit or delete it like any document. Agent packages join templates later (#2558).
export const PROJECT_TEMPLATES = {
  book: {
    folders: ["manuscript", "kb"],
    files: [
      { path: "manuscript/Chapter 1.md", markdown: "# Chapter 1\n\n" },
      {
        path: "AGENTS.md",
        markdown: `# This book

Long-form fiction. Chapters live in \`manuscript/\`, one document per chapter, in reading order. Facts about characters, places and events live in \`kb/\`.

- Write in the author's voice: match the tense, point of view and style already on the page.
- Before writing about a character, place or past event, read what \`kb/\` says about it. Add new facts there.
`,
      },
    ],
  },
  article: {
    folders: ["research"],
    files: [
      { path: "Draft.md", markdown: "# Draft\n\n" },
      {
        path: "AGENTS.md",
        markdown: `# This article

Nonfiction: an article, essay or post. The piece is \`Draft.md\`. Sources and notes live in \`research/\`.

- Write in the author's voice: plain and direct.
- Each factual claim should trace to a source in \`research/\`. Point out the ones that don't.
`,
      },
    ],
  },
  world: {
    folders: ["characters", "places", "factions", "timeline", "rules"],
    files: [
      {
        path: "AGENTS.md",
        markdown: `# This world

A setting for stories. One document per character, place or faction in its folder. \`timeline/\` holds events in order; \`rules/\` holds how the world works.

- These documents are canon. Before adding a fact, check it against what is here; when it contradicts something, say so instead of picking one.
`,
      },
    ],
  },
  script: {
    folders: ["episodes", "notes"],
    files: [
      { path: "episodes/Episode 1.md", markdown: "# Episode 1\n\n" },
      {
        path: "AGENTS.md",
        markdown: `# This script

A screenplay or video series. Each episode is a document in \`episodes/\`. Characters, outlines and research live in \`notes/\`.

- Keep script format: scene headings, action, then dialogue.
`,
      },
    ],
  },
  blank: { folders: [], files: [] },
} as const satisfies Record<string, ProjectTemplateContents>;

export type ProjectTemplate = keyof typeof PROJECT_TEMPLATES;

export function isProjectTemplate(input: unknown): input is ProjectTemplate {
  return typeof input === "string" && Object.hasOwn(PROJECT_TEMPLATES, input);
}

export * from "./space-sharing.js";
