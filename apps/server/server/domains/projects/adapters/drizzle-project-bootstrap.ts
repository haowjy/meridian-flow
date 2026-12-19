import { randomUUID } from "node:crypto";
import { childAtSegment, proseName } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { projects } from "@meridian/database";
import { childrenOf, LIVE, ROOT, SYSTEM_ACTOR } from "@meridian/project-tree";
import { and, eq } from "drizzle-orm";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import { spaceAccessFor } from "../../../shared/space-membership.js";
import type { DocumentCreationAggregate, MarkdownDocumentStore } from "../../collab/index.js";
import type { TreeListStore } from "../../tree/index.js";
import type { ProjectRepository } from "../ports/project-repository.js";

const CHAPTER_TITLE = "Chapter 1";
const CHAPTER_NAME = proseName(CHAPTER_TITLE);

class BootstrapDocumentSeedError extends Error {
  constructor(cause: unknown) {
    super(
      cause instanceof Error ? cause.message : `Failed to seed chapter document: ${String(cause)}`,
      { cause },
    );
  }
}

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
    Pick<DocumentCreationAggregate, "createDocument">;
  treeLists: TreeListStore;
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

  async function createChapter(projectId: ProjectId): Promise<DocumentId> {
    async function seedDocument(documentId: DocumentId): Promise<void> {
      try {
        const seeded = await deps.documents.seedFromMarkdown(
          documentId,
          deps.documents.bindStatic(`# ${CHAPTER_TITLE}\n\n`),
          { type: "system" },
        );
        if (!seeded.ok) {
          throw new Error(`Failed to seed chapter document: ${seeded.error.code}`);
        }
      } catch (cause) {
        throw new BootstrapDocumentSeedError(cause);
      }
    }

    const documentId = randomUUID() as DocumentId;
    const created = await deps.documents.createDocument({
      persistIdentity: async () => {
        await deps.treeLists.submit({
          lists: [{ kind: "project", projectId }],
          make: ([{ writer }]) => {
            const folder = childAtSegment(
              childrenOf(writer.view(LIVE), ROOT),
              "manuscript",
              "folder",
            );
            if (!folder) throw new Error("Book template has no manuscript folder");
            writer.create(LIVE, SYSTEM_ACTOR, {
              kind: "document",
              filetype: "markdown",
              name: CHAPTER_NAME,
              parent: folder.id,
              node: documentId,
            });
          },
        });
        return documentId;
      },
      initializeContent: (claimedId) => seedDocument(claimedId),
    });
    if (!created.created) {
      throw new Error("Failed to claim default chapter document path");
    }
    return documentId;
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
        const documentId = await createChapter(project.id);
        return {
          projectId: project.id,
          documentId,
          uri: `manuscript/${CHAPTER_NAME}`,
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
        if (!(cause instanceof BootstrapDocumentSeedError)) throw cause;
        return false;
      }
    },
    async ensureDefaultBootstrap(userId) {
      return attemptDefaultBootstrap(userId);
    },
  };
}
