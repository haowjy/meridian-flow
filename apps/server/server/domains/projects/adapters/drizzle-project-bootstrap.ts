import { randomUUID } from "node:crypto";
import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { projects } from "@meridian/database";
import { and, eq } from "drizzle-orm";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import { spaceAccessFor } from "../../../shared/space-membership.js";
import type { DocumentCreationAggregate, MarkdownDocumentStore } from "../../collab/index.js";
import type { TreeListStore } from "../../tree/index.js";
import { seedProjectTemplate, TemplateSeedError } from "../create-project.js";
import type { ProjectRepository } from "../ports/project-repository.js";

export type ProjectBootstrapRepository = {
  ensureDefaultBootstrapReady(userId: UserId): Promise<boolean>;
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

  async function attemptDefaultBootstrap(userId: UserId): Promise<void> {
    const projectId = randomUUID() as ProjectId;
    await runInDrizzleTransaction(
      db,
      { label: "project.bootstrap", writeKeys: { accounts: [userId], projects: [projectId] } },
      async () => {
        const tx = currentDrizzleDb(db) as BootstrapDb;
        if (await hasLiveProject(tx, userId)) return;
        const project = await deps.projects.create({
          id: projectId,
          userId,
          description: "You are a helpful writing assistant for long-form fiction.",
        });
        await seedProjectTemplate(deps, project.id, "book");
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
  };
}
