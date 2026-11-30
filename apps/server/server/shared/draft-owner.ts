import {
  type DraftId,
  type DraftOwner,
  newDraftId,
  type ProjectId,
  type ThreadId,
  type UserId,
  type WorkId,
} from "@meridian/contracts";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import { workLifecycleState } from "@meridian/contracts/works";
import { drafts, threads, works } from "@meridian/database/schema";
import { and, eq, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb, requireWriteKeys } from "./drizzle-transaction.js";

export type OwnerIds = { workIds: string[]; lineageRootIds: string[] };

export type OwnerFate = ClosedOwnerWhy | "purged" | null;

export function ownerFateOf(
  state: "active" | "archived" | "frozen" | "deleted" | "missing",
): OwnerFate {
  switch (state) {
    case "active":
      return null;
    case "archived":
      return "work_archived";
    case "frozen":
      return "chat_frozen";
    case "deleted":
      return "work_deleted";
    case "missing":
      return "purged";
  }
}

export type WriteOwner = { projectId: string } & (
  | { threadId: string }
  | { owner: DraftOwner; draftId?: string }
);

export async function readOwnerFate(db: DrizzleDb, input: WriteOwner): Promise<OwnerFate> {
  requireWriteKeys({ projects: [input.projectId] });
  const owner =
    "threadId" in input
      ? sql`SELECT CASE WHEN w.is_no_work THEN NULL ELSE w.id END AS work_id,
                 CASE WHEN w.is_no_work THEN root.id ELSE NULL END AS root_id,
                 root.draft_id, true AS needs_draft
          FROM threads t
          JOIN threads root ON root.id = t.root_thread_id
          JOIN thread_works tw ON tw.thread_id = t.id AND tw.is_primary
          JOIN works w ON w.id = tw.work_id
          WHERE t.id = ${input.threadId}::uuid AND t.project_id = ${input.projectId}::uuid`
      : sql`SELECT ${input.owner.kind === "work" ? input.owner.workId : null}::uuid AS work_id,
                 ${input.owner.kind === "lineage" ? input.owner.rootThreadId : null}::uuid AS root_id,
                 ${input.draftId ?? null}::text AS draft_id,
                 ${input.draftId !== undefined}::boolean AS needs_draft`;
  const [row] = await currentDrizzleDb(db).execute<{
    kept: boolean;
    archived_at: Date | null;
    deleted_at: Date | null;
    frozen: boolean;
  }>(sql`
    SELECT (NOT o.needs_draft OR d.id IS NOT NULL) AND
           (w.id IS NOT NULL OR root.id IS NOT NULL) AS kept,
           w.archived_at, w.deleted_at,
           root.id IS NOT NULL AND NOT ${lineageHasLiveMember(sql`root.id`)} AS frozen
    FROM (${owner}) o
    LEFT JOIN works w ON w.id = o.work_id AND w.project_id = ${input.projectId}::uuid
    LEFT JOIN threads root ON root.id = o.root_id AND root.project_id = ${input.projectId}::uuid
    LEFT JOIN drafts d ON d.id = o.draft_id AND d.project_id = ${input.projectId}::uuid
  `);
  return ownerFateOf(
    !row?.kept
      ? "missing"
      : row.frozen
        ? "frozen"
        : workLifecycleState({ archivedAt: row.archived_at, deletedAt: row.deleted_at }),
  );
}

export function lineageHasLiveMember(rootThreadId: string | SQLWrapper) {
  return sql<boolean>`EXISTS (SELECT 1 FROM threads member WHERE member.root_thread_id = ${rootThreadId} AND member.deleted_at IS NULL)`;
}

export function chatOwner(
  thread: { projectId: string; rootThreadId: string },
  work: { id: string; isNoWork: boolean },
): DraftOwner {
  return work.isNoWork
    ? { kind: "lineage", projectId: thread.projectId, rootThreadId: thread.rootThreadId }
    : { kind: "work", workId: work.id };
}

export function draftOwnerSql(): {
  workId: SQL<string | null>;
  rootThreadId: SQL<string | null>;
  handle: SQL<string | null>;
} {
  const draftId = sql`${drafts}.${sql.identifier("id")}`;
  const workId = sql`${drafts}.${sql.identifier("work_id")}`;
  const lineageRoot = sql`(SELECT ot.id FROM threads ot WHERE ot.draft_id = ${draftId} AND ${workId} IS NULL LIMIT 1)`;
  return {
    workId: sql<string | null>`${workId}::text`,
    rootThreadId: sql<string | null>`${lineageRoot}`,
    handle: sql<string | null>`COALESCE(
      (SELECT ow.handle FROM works ow WHERE ow.id = ${workId}),
      (SELECT ot.ref FROM threads ot WHERE ot.id = ${lineageRoot})
    )`,
  };
}

export function workDefaultDraftSql(): SQL<DraftId | null> {
  return sql<DraftId | null>`(SELECT dd.id FROM drafts dd
    WHERE dd.work_id = ${works}.${sql.identifier("id")} AND dd.is_default)`;
}

export function ownerOfColumns(columns: {
  projectId: string;
  workId: string | null;
  rootThreadId: string | null;
}): DraftOwner | null {
  if (columns.workId) return { kind: "work", workId: columns.workId };
  if (columns.rootThreadId)
    return { kind: "lineage", projectId: columns.projectId, rootThreadId: columns.rootThreadId };
  return null;
}

export function draftOfOwnerSql(owner: DraftOwner): SQL<string | null> {
  return owner.kind === "work"
    ? sql<
        string | null
      >`(SELECT d.id FROM drafts d WHERE d.work_id = ${owner.workId}::uuid AND d.is_default)`
    : sql<
        string | null
      >`(SELECT t.draft_id FROM threads t WHERE t.id = ${owner.rootThreadId} AND t.project_id = ${owner.projectId})`;
}

export type LineageOwner = {
  state: "active" | "frozen";
  projectId: ProjectId | null;
};

export async function readLineageOwners(
  db: DrizzleDb,
  rootThreadIds: readonly string[],
): Promise<ReadonlyMap<string, LineageOwner>> {
  const roots = [...new Set(rootThreadIds)].sort();
  const owners = new Map<string, LineageOwner>();
  if (roots.length === 0) return owners;
  const rows = await currentDrizzleDb(db).execute<{
    root: string;
    project_id: ProjectId | null;
    live: boolean;
  }>(
    sql`SELECT r.id::text AS root, t.project_id, ${lineageHasLiveMember(sql`r.id`)} AS live
        FROM unnest(${sql`ARRAY[${sql.join(
          roots.map((root) => sql`${root}::uuid`),
          sql`, `,
        )}]`}) AS r(id)
        LEFT JOIN threads t ON t.id = r.id`,
  );
  for (const row of rows) {
    owners.set(row.root, { state: row.live ? "active" : "frozen", projectId: row.project_id });
  }
  return owners;
}

export async function rootDraftFor(
  db: DrizzleDb,
  workId: string | null | undefined,
  requested: string | null | undefined,
): Promise<string | null> {
  if (!workId) return requested ?? null;
  const [row] = await currentDrizzleDb(db).execute<{
    no_work: boolean;
    named: string | null;
    fallback: string | null;
  }>(sql`
    SELECT w.is_no_work AS no_work,
      (SELECT d.id FROM drafts d WHERE d.work_id = w.id AND d.id = ${requested ?? null}
        AND d.deleted_at IS NULL) AS named,
      (SELECT d.id FROM drafts d WHERE d.work_id = w.id AND d.is_default) AS fallback
    FROM works w WHERE w.id = ${workId}::uuid`);
  if (!row || row.no_work) return requested ?? null;
  return row.named ?? row.fallback;
}

export async function carryRootDraft(
  db: DrizzleDb,
  threadId: string,
  workId: string,
): Promise<string[]> {
  const tx = currentDrizzleDb(db);
  const [row] = await tx.execute<{
    draft_id: string;
    draft_work: string | null;
    was_default: boolean;
    dest: string | null;
    project_id: string;
    created_by: string;
    shared: boolean;
  }>(sql`
    SELECT t.draft_id, d.work_id::text AS draft_work, d.is_default AS was_default,
      CASE WHEN w.is_no_work THEN NULL ELSE w.id::text END AS dest,
      t.project_id::text AS project_id, t.created_by_user_id::text AS created_by,
      EXISTS (SELECT 1 FROM threads o WHERE o.draft_id = t.draft_id AND o.id <> t.id) AS shared
    FROM threads t JOIN drafts d ON d.id = t.draft_id, works w
    WHERE t.id = ${threadId}::uuid AND t.root_thread_id = t.id AND w.id = ${workId}::uuid
  `);
  if (!row || row.draft_work === row.dest) return [];
  if (!row.shared) {
    await tx.execute(sql`
      UPDATE drafts SET work_id = ${row.dest}::uuid,
        is_default = ${row.dest}::uuid IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM drafts o WHERE o.work_id = ${row.dest}::uuid AND o.is_default)
      WHERE id = ${row.draft_id}`);
    if (row.draft_work && row.was_default)
      await tx.insert(drafts).values({
        id: newDraftId() as DraftId,
        projectId: row.project_id as ProjectId,
        workId: row.draft_work as WorkId,
        isDefault: true,
        createdBy: row.created_by as UserId,
      });
    return [row.draft_work, row.dest].filter((work) => work !== null);
  }
  let next: string | null = null;
  if (row.dest) {
    const [found] = await tx
      .select({ id: drafts.id })
      .from(drafts)
      .where(and(eq(drafts.workId, row.dest as WorkId), eq(drafts.isDefault, true)));
    next = found?.id ?? null;
  } else {
    next = newDraftId();
    await tx.insert(drafts).values({
      id: next as DraftId,
      projectId: row.project_id as ProjectId,
      createdBy: row.created_by as UserId,
    });
  }
  if (next)
    await tx
      .update(threads)
      .set({ draftId: next as DraftId })
      .where(eq(threads.id, threadId as ThreadId));
  return [];
}
