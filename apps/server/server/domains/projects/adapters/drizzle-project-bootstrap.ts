import { randomUUID } from "node:crypto";
import { proseName } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { projects } from "@meridian/database";
import { and, eq } from "drizzle-orm";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import { spaceAccessFor } from "../../../shared/space-membership.js";
import type { DocumentCreationAggregate, MarkdownDocumentStore } from "../../collab/index.js";
import type { TreeListStore } from "../../tree/index.js";
import { seedProjectTemplate, TemplateSeedError } from "../create-project.js";
import type { ProjectRepository } from "../ports/project-repository.js";

const STARTER_CHAPTER_PATH = `manuscript/${proseName("Chapter 1")}`;

export type ProjectBootstrapResult = {
  projectId: ProjectId;
  documentId: DocumentId;
  uri: string;
};

export type ProjectBootstrapRepository = {
  ensureDefaultBootstrapReady(userId: UserId): Promise<boolean>;
  ensureDefaultBootstrap(userId: UserId): Promise<ProjectBootstrapResult | null>;
};

export function createDrizzleProjectBootstrapRepository(deps: {
  db: Database;
  projects: Pick<ProjectRepository, "create">;
  documents: Pick<MarkdownDocumentStore, "seedFromMarkdown" | "bindStatic"> &
    Pick<DocumentCreationAggregate, "createDocuments">;
  treeLists: Pick<TreeListStore, "submit">;
}): ProjectBootstrapRepository {
  const { db } = deps;
  type BootstrapDb = Pick<Database, "select">;

  async function hasLiveProject(tx: BootstrapDb, userId: UserId): Promise<boolean> {
    const [existing] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(spaceAccessFor(userId, "owner"), eq(projects.isPersonal, false)))
      .limit(1);
    return existing !== undefined;
  }

  async function attemptDefaultBootstrap(userId: UserId): Promise<ProjectBootstrapResult | null> {
    const projectId = randomUUID() as ProjectId;
    return runInDrizzleTransaction(
      db,
      { label: "project.bootstrap", writeKeys: { accounts: [userId], projects: [projectId] } },
      async () => {
        const tx = currentDrizzleDb(db) as BootstrapDb;
        if (await hasLiveProject(tx, userId)) return null;
        const project = await deps.projects.create({
          id: projectId,
          userId,
          description: "You are a helpful writing assistant for long-form fiction.",
        });
        const seeded = await seedProjectTemplate(deps, project.id, "book");
        const chapter = seeded.find((file) => file.path === STARTER_CHAPTER_PATH);
        if (!chapter) {
          throw new TemplateSeedError(new Error("Book template has no starter chapter"));
        }
        return {
          projectId: project.id,
          documentId: chapter.documentId,
          uri: chapter.path,
        } satisfies ProjectBootstrapResult;
      },
    );
  }

  return {
    async ensureDefaultBootstrapReady(userId) {
      if (await hasLiveProject(db, userId)) return true;
      try {
        await attemptDefaultBootstrap(userId);
        return true;
      } catch (cause) {
        if (!(cause instanceof TemplateSeedError)) throw cause;
        return false;
      }
    },
    async ensureDefaultBootstrap(userId) {
      return attemptDefaultBootstrap(userId);
    },
  };
}
