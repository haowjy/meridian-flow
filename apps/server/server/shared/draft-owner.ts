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

export type WriteOwner = { projectId: string } & (
  | { threadId: string }
  | { owner: DraftOwner; draftId?: string }
);

export async function readOwnerFate(db: DrizzleDb, input: WriteOwner): Promise<OwnerFate> {
  requireWriteKeys({ projects: [input.projectId] });
  const [fate] = await readOwnerFates(db, [input]);
  return fate!;
}

export async function readOwnerFates(
  db: DrizzleDb,
  inputs: readonly WriteOwner[],
): Promise<OwnerFate[]> {
  if (inputs.length === 0) return [];
  const requests = inputs.map((input, i) => ({
    i,
    project_id: input.projectId,
    thread_id: "threadId" in input ? input.threadId : null,
    work_id: "owner" in input && input.owner.kind === "work" ? input.owner.workId : null,
    root_id: "owner" in input && input.owner.kind === "lineage" ? input.owner.rootThreadId : null,
    draft_id: "draftId" in input ? input.draftId : null,
  }));
  const rows = await currentDrizzleDb(db).execute<{
    kept: boolean;
    archived_at: Date | null;
    deleted_at: Date | null;
    frozen: boolean;
  }>(sql`
    WITH requests AS (
      SELECT * FROM json_to_recordset(${JSON.stringify(requests)}::json)
        AS r(i int, project_id uuid, thread_id uuid, work_id uuid, root_id uuid, draft_id text)
    ), owners AS (
      SELECT r.i, r.project_id, r.work_id, r.root_id, r.draft_id, r.draft_id IS NOT NULL AS needs_draft
      FROM requests r WHERE r.thread_id IS NULL
      UNION ALL
      SELECT r.i, r.project_id, CASE WHEN w.is_no_work THEN NULL ELSE w.id END,
        CASE WHEN w.is_no_work THEN root.id ELSE NULL END, root.draft_id, true
      FROM requests r
      LEFT JOIN threads t ON t.id = r.thread_id AND t.project_id = r.project_id
      LEFT JOIN threads root ON root.id = t.root_thread_id
      LEFT JOIN thread_works tw ON tw.thread_id = t.id AND tw.is_primary
      LEFT JOIN works w ON w.id = tw.work_id
      WHERE r.thread_id IS NOT NULL
    )
    SELECT (NOT o.needs_draft OR d.id IS NOT NULL) AND
           (w.id IS NOT NULL OR root.id IS NOT NULL) AS kept,
           w.archived_at, w.deleted_at,
           root.id IS NOT NULL AND NOT ${lineageHasLiveMember(sql`root.id`)} AND
             NOT (o.draft_id IS NOT NULL AND ${draftHasLiveRoot(sql`o.draft_id`)}) AS frozen
    FROM owners o
    LEFT JOIN works w ON w.id = o.work_id AND w.project_id = o.project_id
    LEFT JOIN threads root ON root.id = o.root_id AND root.project_id = o.project_id
    LEFT JOIN drafts d ON d.id = o.draft_id AND d.project_id = o.project_id
    ORDER BY o.i
  `);
  return rows.map((row) => {
    if (!row.kept) return "purged";
    if (row.frozen) return "chat_frozen";
    const state = workLifecycleState({ archivedAt: row.archived_at, deletedAt: row.deleted_at });
    return state === "active" ? null : state === "archived" ? "work_archived" : "work_deleted";
  });
}

export function lineageHasLiveMember(rootThreadId: string | SQLWrapper) {
  return sql<boolean>`EXISTS (SELECT 1 FROM threads member WHERE member.root_thread_id = ${rootThreadId} AND member.deleted_at IS NULL)`;
}

/** Several root chats can name one No Work draft; it stays writable while any of their lineages lives. */
export function draftHasLiveRoot(draftId: SQLWrapper) {
  return sql<boolean>`EXISTS (SELECT 1 FROM threads naming WHERE naming.draft_id = ${draftId}
    AND ${lineageHasLiveMember(sql`naming.id`)})`;
}

/** The root chats naming a No Work draft decide who reaches it: one shared with the Space lets
 * every member read it, and creating one lets that account write it. */
export type DraftAudience = { shared: boolean; creators: UserId[] };

/** `drafts.id` qualified: a bare column inside these subqueries would bind to `threads.id`. */
export const draftsIdColumn = sql`${drafts}.${sql.identifier("id")}`;

export function draftAudienceSql(draftId: SQLWrapper) {
  return sql<DraftAudience | null>`(SELECT CASE WHEN count(*) > 0 THEN json_build_object(
      'shared', bool_or(a.visibility = 'space'),
      'creators', json_agg(DISTINCT a.created_by_user_id)) END
    FROM threads a WHERE a.draft_id = ${draftId} AND a.root_thread_id = a.id)`;
}

export function draftReach(audience: DraftAudience, accountId: string): "write" | "read" | null {
  if (audience.creators.includes(accountId as UserId)) return "write";
  return audience.shared ? "read" : null;
}

/** `draftReach` in SQL: whether `accountId` reaches the No Work draft at `level`. */
export function draftReachesSql(draftId: SQLWrapper, accountId: string, level: "read" | "write") {
  return sql<boolean>`EXISTS (SELECT 1 FROM threads a WHERE a.draft_id = ${draftId}
    AND a.root_thread_id = a.id AND (a.created_by_user_id = ${accountId}::uuid
      ${level === "read" ? sql`OR a.visibility = 'space'` : sql``}))`;
}

/** The root chat a No Work draft is labelled and keyed by: the earliest live one, else the
 * earliest. It says nothing about who may see the draft: that is `DraftAudience`. */
export function lineageRootOf(draftId: SQLWrapper) {
  return sql<string | null>`(SELECT ot.id FROM threads ot WHERE ot.draft_id = ${draftId}
    ORDER BY NOT ${lineageHasLiveMember(sql`ot.id`)}, ot.created_at, ot.id LIMIT 1)`;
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
  const draftId = draftsIdColumn;
  const workId = sql`${drafts}.${sql.identifier("work_id")}`;
  const lineageRoot = sql`(CASE WHEN ${workId} IS NULL THEN ${lineageRootOf(draftId)} END)`;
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

const self = (column: string) => sql`${threads}.${sql.identifier(column)}`;
export const chatDraftId = sql<string>`COALESCE(
  (SELECT d.id FROM threads root JOIN drafts d ON d.id = root.draft_id
    WHERE root.id = ${self("root_thread_id")} AND d.deleted_at IS NULL
      AND d.work_id IS NOT DISTINCT FROM (
        SELECT CASE WHEN w.is_no_work THEN NULL ELSE w.id END
        FROM thread_works tw JOIN works w ON w.id = tw.work_id
        WHERE tw.thread_id = ${self("id")} AND tw.is_primary)),
  (SELECT d.id FROM thread_works tw JOIN drafts d ON d.work_id = tw.work_id AND d.is_default
    WHERE tw.thread_id = ${self("id")} AND tw.is_primary),
  ${self("draft_id")},
  (SELECT root.draft_id FROM threads root WHERE root.id = ${self("root_thread_id")}))`;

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
  requireWriteKeys({ projects: [row.project_id] });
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
