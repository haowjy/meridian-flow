import { randomUUID } from "node:crypto";
import {
  PROJECT_TEMPLATES,
  type Project,
  type ProjectTemplate,
} from "@meridian/contracts/projects";
import {
  childAtSegment,
  documentFilenameAt,
  renderFilename,
  sourceAddress,
} from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { childrenOf, LIVE, ROOT, SYSTEM_ACTOR, type TreeWriter } from "@meridian/project-tree";
import {
  runInDrizzleSavepoint,
  runInDrizzleTransaction,
} from "../../shared/drizzle-transaction.js";
import { WriteKeysMissing } from "../../shared/write-keys.js";
import type { DocumentCreationAggregate, MarkdownDocumentStore } from "../collab/index.js";
import type { TreeListStore } from "../tree/index.js";
import type { CreateProjectInput, ProjectRepository } from "./ports/project-repository.js";

export class TemplateSeedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : `Failed to seed template: ${String(cause)}`, {
      cause,
    });
  }
}

export type SeededTemplateFile = {
  path: string;
  documentId: DocumentId;
};

export type TemplateSeedDeps = {
  documents: Pick<MarkdownDocumentStore, "seedFromMarkdown" | "bindStatic"> &
    Pick<DocumentCreationAggregate, "createDocuments">;
  treeLists: Pick<TreeListStore, "submit">;
};

export type CreateProjectWithTemplateInput = CreateProjectInput & {
  template?: ProjectTemplate;
};

export type CreateProjectDeps = TemplateSeedDeps & {
  db: Database;
  projects: Pick<ProjectRepository, "create">;
  onSeedFailure?: (projectId: ProjectId, template: ProjectTemplate, error: unknown) => void;
};

function ensureFolder(writer: TreeWriter, segments: readonly string[]): string {
  let parent: string = ROOT;
  for (const segment of segments) {
    const existing = childAtSegment(childrenOf(writer.view(LIVE), parent), segment, "folder");
    if (existing) {
      parent = existing.id;
      continue;
    }
    parent = writer.create(LIVE, SYSTEM_ACTOR, {
      kind: "folder",
      name: segment,
      parent,
    }).node;
  }
  return parent;
}

export async function seedProjectTemplate(
  deps: TemplateSeedDeps,
  projectId: ProjectId,
  template: ProjectTemplate,
): Promise<SeededTemplateFile[]> {
  const spec = PROJECT_TEMPLATES[template];
  if (spec.folders.length === 0 && spec.files.length === 0) return [];

  const plannedFiles = spec.files.map((file) => {
    const segments = file.path.split("/").filter(Boolean);
    const parsed = documentFilenameAt(sourceAddress("space", file.path));
    if (!parsed.ok) {
      throw new TemplateSeedError(
        new Error(`Invalid template path ${file.path}: ${parsed.error.message}`),
      );
    }
    return {
      path: file.path,
      dir: segments.slice(0, -1),
      name: renderFilename(parsed.value.name, parsed.value.extension),
      filetype: parsed.value.filetype,
      markdown: file.markdown,
      documentId: randomUUID() as DocumentId,
    };
  });

  const persistTree = async (): Promise<readonly DocumentId[]> => {
    await deps.treeLists.submit({
      lists: [{ kind: "project", projectId }],
      make: ([{ writer }]) => {
        for (const folder of spec.folders) {
          ensureFolder(writer, folder.split("/").filter(Boolean));
        }
        for (const file of plannedFiles) {
          const parent = ensureFolder(writer, file.dir);
          writer.create(LIVE, SYSTEM_ACTOR, {
            kind: "document",
            filetype: file.filetype,
            name: file.name,
            parent,
            node: file.documentId,
          });
        }
      },
    });
    return plannedFiles.map((file) => file.documentId);
  };

  try {
    if (plannedFiles.length === 0) {
      await persistTree();
      return [];
    }
    const created = await deps.documents.createDocuments({
      persistIdentities: persistTree,
      initializeContent: async () => {
        for (const file of plannedFiles) {
          const seeded = await deps.documents.seedFromMarkdown(
            file.documentId,
            deps.documents.bindStatic(file.markdown, file.filetype),
            { type: "system" },
          );
          if (!seeded.ok) {
            throw new Error(`Failed to seed template document ${file.path}: ${seeded.error.code}`);
          }
        }
      },
    });
    if (!created.created) {
      throw new Error("Failed to claim template document paths");
    }
    return plannedFiles.map(({ path, documentId }) => ({ path, documentId }));
  } catch (cause) {
    if (cause instanceof WriteKeysMissing || cause instanceof TemplateSeedError) throw cause;
    throw new TemplateSeedError(cause);
  }
}

export async function createProject(
  deps: CreateProjectDeps,
  input: CreateProjectWithTemplateInput,
): Promise<Project> {
  const id = input.id ?? (randomUUID() as ProjectId);
  const template = input.template ?? "book";
  return runInDrizzleTransaction(
    deps.db,
    { label: "project.create", writeKeys: { accounts: [input.userId], projects: [id] } },
    async () => {
      const project = await deps.projects.create({
        id,
        userId: input.userId,
        title: input.title,
        description: input.description,
      });
      const spec = PROJECT_TEMPLATES[template];
      if (spec.folders.length > 0 || spec.files.length > 0) {
        try {
          await runInDrizzleSavepoint(deps.db, () =>
            seedProjectTemplate(deps, project.id, template),
          );
        } catch (cause) {
          if (!(cause instanceof TemplateSeedError)) throw cause;
          deps.onSeedFailure?.(project.id, template, cause);
        }
      }
      return project;
    },
  );
}
