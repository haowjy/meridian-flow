import type { Project, ProjectCounts } from "@meridian/contracts/projects";
import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { contextSources, documentBlockRooms, documents, projects } from "@meridian/database/schema";
import { and, count, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  runInDrizzleTransaction,
} from "../../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../../shared/uuid.js";
import { provisionProjectSources } from "../../../context/index.js";
import type { FileAccessChanges } from "../../../file-policy/index.js";
import { LIVE_TREE, visibleDocuments } from "../../../tree/index.js";
import type {
  CreateProjectInput,
  ListProjectsOptions,
  ProjectRepository,
} from "../../ports/project-repository.js";
import { DEFAULT_PROJECT_TITLE, nextProjectSlug } from "./shared.js";

type ProjectRow = typeof projects.$inferSelect;
function mapProject(row: ProjectRow): Project {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    slug: row.slug,
    systemPrompt: row.systemPrompt,
    settings: row.settings,
    lastActivityAt: row.lastActivityAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}
export interface DrizzleProjectRepositoryDeps {
  db: Database;
  fileAccessChanges: Pick<FileAccessChanges, "publish">;
  ensureNoWork: (projectId: ProjectId) => Promise<unknown>;
}
export function createDrizzleProjectRepository(
  deps: DrizzleProjectRepositoryDeps,
): ProjectRepository {
  const { db } = deps;
  return {
    async create(input: CreateProjectInput): Promise<Project> {
      const id = input.id ?? crypto.randomUUID();
      return runInDrizzleTransaction(
        db,
        { label: "project.create", writeKeys: { accounts: [input.userId], projects: [id] } },
        async () => {
          const title = input.title?.trim() || DEFAULT_PROJECT_TITLE;
          const tx = currentDrizzleDb(db);
          const reserved = await tx
            .select({ slug: projects.slug })
            .from(projects)
            .where(eq(projects.userId, input.userId));
          const [row] = await tx
            .insert(projects)
            .values({
              id,
              userId: input.userId,
              name: title,
              slug: nextProjectSlug(
                title,
                reserved.map((row) => row.slug),
              ),
              systemPrompt: input.description ?? null,
            })
            .returning();
          if (!row) throw new Error("Failed to create project");
          await provisionProjectSources(db, row.id);
          await deps.ensureNoWork(row.id);
          return mapProject(row);
        },
      );
    },
    async findById(id: ProjectId): Promise<Project | null> {
      if (!isUuid(id)) return null;
      const [row] = await currentDrizzleDb(db)
        .select()
        .from(projects)
        .where(eq(projects.id, id))
        .limit(1);
      return row ? mapProject(row) : null;
    },
    async findLiveByOwnerSlug(userId: UserId, slug: string): Promise<Project | null> {
      const [row] = await currentDrizzleDb(db)
        .select()
        .from(projects)
        .where(
          and(eq(projects.userId, userId), eq(projects.slug, slug), isNull(projects.deletedAt)),
        )
        .limit(1);
      return row ? mapProject(row) : null;
    },
    async listByUser(
      userId: UserId,
      opts?: ListProjectsOptions,
    ): Promise<Array<Project & ProjectCounts>> {
      const tx = currentDrizzleDb(db);
      const pattern = opts?.search ? `%${opts.search}%` : null;
      const rows = await tx
        .select()
        .from(projects)
        .where(
          and(
            eq(projects.userId, userId),
            opts?.includeDeleted ? undefined : isNull(projects.deletedAt),
            pattern
              ? or(ilike(projects.name, pattern), ilike(projects.systemPrompt, pattern))
              : undefined,
          ),
        )
        .orderBy(desc(projects.lastActivityAt));
      if (rows.length === 0) return [];

      const live = visibleDocuments(LIVE_TREE);
      const totals = await tx
        .select({
          projectId: contextSources.projectId,
          documentCount: count(),
          wordCount: sql<number>`coalesce(sum(${documentBlockRooms.wordCount}), 0)`.mapWith(Number),
        })
        .from(contextSources)
        .innerJoin(live, eq(live.contextSourceId, contextSources.id))
        .innerJoin(documents, eq(documents.id, live.id))
        .leftJoin(documentBlockRooms, eq(documentBlockRooms.documentId, live.id))
        .where(
          and(
            inArray(
              contextSources.projectId,
              rows.map(({ id }) => id),
            ),
            inArray(contextSources.slug, ["manuscript", "kb", "unfiled"]),
            isNull(contextSources.deletedAt),
            isNull(documents.contentPurgedAt),
          ),
        )
        .groupBy(contextSources.projectId);
      const counts = new Map(totals.map(({ projectId, ...total }) => [projectId, total]));
      return rows.map((row) => ({
        ...mapProject(row),
        ...(counts.get(row.id) ?? { documentCount: 0, wordCount: 0 }),
      }));
    },
    async rename(id: ProjectId, title: string): Promise<Project> {
      const rename = async () => {
        const [row] = await currentDrizzleDb(db)
          .update(projects)
          .set({ name: title, updatedAt: new Date() })
          .where(eq(projects.id, id))
          .returning();
        if (!row) throw new Error(`Project not found: ${id}`);
        return mapProject(row);
      };
      const scope = { label: "project.rename", writeKeys: { projects: [id] } };
      return runInDrizzleTransaction(db, scope, rename);
    },
    async softDelete(id: ProjectId): Promise<Project> {
      return runInDrizzleTransaction(
        db,
        { label: "project.delete", writeKeys: { projects: [id] } },
        async () => {
          const activeDb = currentDrizzleDb(db);
          const [existing] = await activeDb
            .select()
            .from(projects)
            .where(eq(projects.id, id))
            .limit(1);
          if (!existing) throw new Error(`Project not found: ${id}`);
          if (existing.deletedAt) return mapProject(existing);
          const now = new Date();
          const [row] = await activeDb
            .update(projects)
            .set({ deletedAt: now, updatedAt: now, lastActivityAt: now })
            .where(eq(projects.id, id))
            .returning();
          if (!row) throw new Error(`Project not found: ${id}`);
          await deps.fileAccessChanges.publish({ projectId: row.id });
          return mapProject(row);
        },
      );
    },
    async restore(id: ProjectId): Promise<Project> {
      return runInDrizzleTransaction(
        db,
        { label: "project.restore", writeKeys: { projects: [id] } },
        async () => {
          const [row] = await currentDrizzleDb(db)
            .update(projects)
            .set({ deletedAt: null, updatedAt: new Date() })
            .where(eq(projects.id, id))
            .returning();
          if (!row) throw new Error(`Project not found: ${id}`);
          return mapProject(row);
        },
      );
    },
  };
}
