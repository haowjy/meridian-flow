import {
  PROJECT_TEMPLATES,
  type Project,
  type ProjectCounts,
  type SpaceRole,
} from "@meridian/contracts/projects";
import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { documentBlockRooms, projects, spaceMembers } from "@meridian/database/schema";
import { LIVE, ROOT, SYSTEM_ACTOR } from "@meridian/project-tree";
import { and, count, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { createError } from "nitro/h3";
import {
  currentDrizzleDb,
  runInDrizzleTransaction,
} from "../../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../../shared/uuid.js";
import type { FileAccessChanges } from "../../../file-policy/index.js";
import { LIVE_TREE, type TreeListStore, visibleDocuments } from "../../../tree/index.js";
import type {
  CreateProjectInput,
  ListProjectsOptions,
  ProjectRepository,
} from "../../ports/project-repository.js";

const DEFAULT_PROJECT_TITLE = "Untitled Project";

type ProjectRow = typeof projects.$inferSelect;
function mapProject(row: ProjectRow): Project {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    isPersonal: row.isPersonal,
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
  treeLists: Pick<TreeListStore, "submit">;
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
          const [row] = await tx
            .insert(projects)
            .values({
              id,
              userId: input.userId,
              name: title,
              systemPrompt: input.description ?? null,
            })
            .returning();
          if (!row) throw new Error("Failed to create project");
          const folders = PROJECT_TEMPLATES[input.template ?? "book"];
          if (folders.length > 0) {
            await deps.treeLists.submit({
              lists: [{ kind: "project", projectId: row.id }],
              make: ([{ writer }]) => {
                writer.createAll(
                  LIVE,
                  SYSTEM_ACTOR,
                  folders.map((name) => ({
                    kind: "folder",
                    name,
                    parent: ROOT,
                  })),
                );
              },
            });
          }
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
    async findForMember(id, userId, includeDeleted) {
      if (!isUuid(id) || !isUuid(userId)) return null;
      const [row] = await currentDrizzleDb(db)
        .select({ project: projects, role: spaceMembers.role })
        .from(projects)
        .innerJoin(spaceMembers, eq(spaceMembers.spaceId, projects.id))
        .where(
          and(
            eq(projects.id, id),
            eq(spaceMembers.userId, userId),
            includeDeleted ? undefined : isNull(projects.deletedAt),
          ),
        );
      return row ? { ...mapProject(row.project), role: row.role } : null;
    },
    async listByUser(
      userId: UserId,
      opts?: ListProjectsOptions,
    ): Promise<Array<Project & ProjectCounts & { role: SpaceRole }>> {
      const tx = currentDrizzleDb(db);
      const pattern = opts?.search ? `%${opts.search}%` : null;
      const rows = await tx
        .select({ project: projects, role: spaceMembers.role })
        .from(projects)
        .innerJoin(spaceMembers, eq(spaceMembers.spaceId, projects.id))
        .where(
          and(
            eq(spaceMembers.userId, userId),
            isNull(projects.deletedAt),
            pattern
              ? or(ilike(projects.name, pattern), ilike(projects.systemPrompt, pattern))
              : undefined,
          ),
        )
        .orderBy(desc(projects.lastActivityAt));
      if (rows.length === 0) return [];

      const projectIds = rows.map(({ project }) => project.id);
      const live = visibleDocuments(LIVE_TREE);
      const totals = await tx
        .select({
          projectId: projects.id,
          documentCount: count(),
          wordCount: sql<number>`coalesce(sum(${documentBlockRooms.wordCount}), 0)`.mapWith(Number),
        })
        .from(projects)
        .innerJoin(live, eq(live.listId, projects.treeListId))
        .leftJoin(documentBlockRooms, eq(documentBlockRooms.documentId, live.id))
        .where(
          and(
            inArray(projects.id, projectIds),
            // Stored segments cannot be traversal names; twin suffixes leave the first character intact.
            sql`${live.segment} NOT LIKE '.%'`,
            sql`(${live.folderId} IS NULL OR ${live.folderId} NOT IN (
              WITH RECURSIVE hidden_folders(id, list_id) AS (
                SELECT t.id, t.list_id FROM tree_nodes t
                JOIN projects p ON p.tree_list_id = t.list_id
                WHERE ${inArray(sql`p.id`, projectIds)} AND t.segment LIKE '.%'
                  AND t.kind = 'folder' AND t.trash_record IS NULL
                UNION
                SELECT t.id, t.list_id FROM tree_nodes t
                JOIN hidden_folders h ON t.parent_id = h.id AND t.list_id = h.list_id
                WHERE t.kind = 'folder' AND t.trash_record IS NULL
              )
              SELECT id FROM hidden_folders
            ))`,
          ),
        )
        .groupBy(projects.id);
      const counts = new Map(totals.map(({ projectId, ...total }) => [projectId, total]));
      return rows.map(({ project, role }) => ({
        ...mapProject(project),
        role,
        ...(counts.get(project.id) ?? { documentCount: 0, wordCount: 0 }),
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
          if (existing.isPersonal)
            throw createError({ statusCode: 409, message: "Personal Space cannot be deleted" });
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
