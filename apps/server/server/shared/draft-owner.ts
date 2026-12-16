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
import { workDraftName } from "@meridian/contracts/drafts";
import { workLifecycleState } from "@meridian/contracts/works";
import { drafts, threads, works } from "@meridian/database/schema";
import { and, asc, desc, eq, isNull, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb, requireWriteKeys } from "./drizzle-transaction.js";

export type OwnerIds = { workIds: string[]; draftIds: DraftId[] };

export type OwnerFate = ClosedOwnerWhy | "purged" | null;
export type OwnerRequest = { draftId: DraftId } | { scratchOwner: DraftOwner };
type WriteOwner = { projectId: string } & (OwnerRequest | { threadId: string });

export function readOwnerFate(db: DrizzleDb, input: WriteOwner): Promise<OwnerFate> {
  requireWriteKeys({ projects: [input.projectId] });
  return previewOwnerFate(db, input);
}

export async function previewOwnerFate(db: DrizzleDb, input: WriteOwner): Promise<OwnerFate> {
  const project = sql`${input.projectId}::uuid`;
  const dbNow = currentDrizzleDb(db);
  if ("scratchOwner" in input && input.scratchOwner.kind === "lineage") {
    const [row] = await dbNow.execute<{ live: boolean }>(sql`
      SELECT ${lineageHasLiveMember(sql`root.id`)} AS live
      FROM threads root WHERE root.id = ${input.scratchOwner.rootThreadId}::uuid
        AND root.project_id = ${project}`);
    return !row ? "purged" : row.live ? null : "chat_frozen";
  }
  const owner =
    "scratchOwner" in input && input.scratchOwner.kind === "work"
      ? sql`SELECT w.archived_at, w.deleted_at, false AS frozen
          FROM works w WHERE w.id = ${input.scratchOwner.workId}::uuid AND w.project_id = ${project}`
      : sql`SELECT w.archived_at, COALESCE(d.deleted_at, w.deleted_at) AS deleted_at,
            d.work_id IS NULL AND NOT ${draftHasLiveChat(sql`d.id`)} AS frozen
          FROM drafts d LEFT JOIN works w ON w.id = d.work_id
          WHERE d.project_id = ${project} AND d.id = ${
            "threadId" in input
              ? sql`(SELECT chat.draft_id FROM threads chat WHERE chat.id = ${input.threadId}::uuid
                AND chat.project_id = ${project})`
              : sql`${"draftId" in input ? input.draftId : null}`
          }`;
  const [row] = await dbNow.execute<{
    archived_at: Date | null;
    deleted_at: Date | null;
    frozen: boolean;
  }>(owner);
  if (!row) return "purged";
  if (row.frozen) return "chat_frozen";
  const state = workLifecycleState({ archivedAt: row.archived_at, deletedAt: row.deleted_at });
  return state === "active" ? null : state === "archived" ? "work_archived" : "work_deleted";
}

export function lineageHasLiveMember(rootThreadId: string | SQLWrapper) {
  return sql<boolean>`EXISTS (SELECT 1 FROM threads member WHERE member.root_thread_id = ${rootThreadId} AND member.deleted_at IS NULL)`;
}

export function draftHasLiveChat(draftId: SQLWrapper) {
  return sql<boolean>`EXISTS (SELECT 1 FROM threads naming WHERE naming.draft_id = ${draftId}
    AND naming.deleted_at IS NULL)`;
}

export type DraftAudience = { shared: boolean; creators: UserId[] };

/** `drafts.id` qualified: a bare column inside these subqueries would bind to `threads.id`. */
export const draftsIdColumn = sql`${drafts}.${sql.identifier("id")}`;

export function draftAudienceSql(draftId: SQLWrapper) {
  return sql<DraftAudience | null>`(SELECT CASE WHEN count(*) > 0 THEN json_build_object(
      'shared', bool_or(a.visibility = 'space'),
      'creators', json_agg(DISTINCT a.created_by_user_id)) END
    FROM threads a WHERE a.draft_id = ${draftId})`;
}

export function draftReach(audience: DraftAudience, accountId: string): "write" | "read" | null {
  if (audience.creators.includes(accountId as UserId)) return "write";
  return audience.shared ? "read" : null;
}

/** `draftReach` in SQL: whether `accountId` reaches the No Work draft at `level`. */
export function draftReachesSql(draftId: SQLWrapper, accountId: string, level: "read" | "write") {
  return sql<boolean>`EXISTS (SELECT 1 FROM threads a WHERE a.draft_id = ${draftId}
    AND (a.created_by_user_id = ${accountId}::uuid
      ${level === "read" ? sql`OR a.visibility = 'space'` : sql``}))`;
}

export function draftLabelSql(draftId: SQLWrapper, field: "ref" | "title") {
  return sql<string | null>`(SELECT ot.${sql.identifier(field)} FROM threads ot
    WHERE ot.draft_id = ${draftId}
    ORDER BY NOT (ot.deleted_at IS NULL AND ot.kind = 'primary'), ot.created_at, ot.id LIMIT 1)`;
}

export function draftHandleSql() {
  return sql<string | null>`COALESCE(
    (SELECT w.handle FROM works w WHERE w.id = ${drafts}.${sql.identifier("work_id")}),
    ${draftLabelSql(draftsIdColumn, "ref")})`;
}

export function workDefaultDraftSql(): SQL<DraftId | null> {
  return sql<DraftId | null>`(SELECT dd.id FROM drafts dd
    WHERE dd.work_id = ${works}.${sql.identifier("id")} AND dd.is_default)`;
}

const draftLabelColumns = { id: drafts.id, name: drafts.name, isDefault: drafts.isDefault };

export async function workDraftLabels(db: DrizzleDb, workId: WorkId) {
  const rows = await currentDrizzleDb(db)
    .select(draftLabelColumns)
    .from(drafts)
    .where(and(eq(drafts.workId, workId), isNull(drafts.deletedAt)))
    .orderBy(desc(drafts.isDefault), asc(drafts.createdAt), asc(drafts.id));
  return rows.map((row) => ({ id: row.id, label: workDraftName(row) }));
}

export function draftLabel(draft: {
  workId: WorkId | null;
  name: string | null;
  isDefault: boolean;
  chatTitle?: string | null;
}): string {
  if (draft.workId) return workDraftName(draft);
  return draft.chatTitle?.trim() || "A chat";
}

export async function readDraftLabel(db: DrizzleDb, draftId: DraftId): Promise<string> {
  const [draft] = await currentDrizzleDb(db)
    .select({
      ...draftLabelColumns,
      workId: drafts.workId,
      chatTitle: draftLabelSql(draftsIdColumn, "title"),
    })
    .from(drafts)
    .where(eq(drafts.id, draftId));
  if (!draft) throw new Error(`Draft not found: ${draftId}`);
  return draftLabel(draft);
}

/**
 * How a new or moved chat gets its draft.
 * - `inherit`: server-read source draft (own fork, Handoff, subagent); may reuse an existing No Work draft.
 * - `pick`: client-named draft (plain chat create or move); reuses an existing draft only inside the named Work,
 *   never an existing No Work draft (otherwise naming any draft id would grant write access to it).
 * - `fresh`: always mints a new draft (e.g. `draft: "new"` subagent).
 * - `workDefault`: the named Work's default draft, or a fresh No Work draft (optionally using `freshId`).
 */
export type ChatDraftIntent =
  | { kind: "inherit"; draftId: DraftId }
  | { kind: "pick"; draftId: DraftId }
  | { kind: "fresh" }
  | { kind: "workDefault"; freshId?: DraftId };

export async function resolveChatDraft(
  db: DrizzleDb,
  input: {
    workId?: string | null;
    projectId: ProjectId;
    userId: UserId;
    intent: ChatDraftIntent;
  },
): Promise<DraftId> {
  const tx = currentDrizzleDb(db);
  const [work] = input.workId
    ? await tx.execute<{ id: WorkId; is_no_work: boolean; default_id: DraftId | null }>(sql`
    SELECT w.id, w.is_no_work, (SELECT d.id FROM drafts d WHERE d.work_id = w.id AND d.is_default) AS default_id
    FROM works w WHERE w.id = ${input.workId}::uuid AND w.project_id = ${input.projectId}::uuid`)
    : [];
  const namedWork = work && !work.is_no_work ? work : null;
  const { intent } = input;
  const lookupId =
    intent.kind === "inherit" || intent.kind === "pick"
      ? intent.draftId
      : intent.kind === "workDefault"
        ? intent.freshId
        : undefined;
  const [existing] = lookupId
    ? await tx
        .select({
          id: drafts.id,
          workId: drafts.workId,
          projectId: drafts.projectId,
          deletedAt: drafts.deletedAt,
        })
        .from(drafts)
        .where(eq(drafts.id, lookupId))
    : [];
  if (namedWork) {
    if (
      (intent.kind === "inherit" || intent.kind === "pick") &&
      existing &&
      existing.workId === namedWork.id &&
      !existing.deletedAt
    ) {
      return existing.id;
    }
    if (intent.kind !== "fresh" && namedWork.default_id) return namedWork.default_id;
  } else if (
    intent.kind === "inherit" &&
    existing &&
    existing.projectId === input.projectId &&
    !existing.workId &&
    !existing.deletedAt
  ) {
    return existing.id;
  }
  const id = !namedWork && lookupId && !existing ? lookupId : newDraftId();
  await tx.insert(drafts).values({
    id,
    projectId: input.projectId,
    workId: namedWork?.id ?? null,
    isDefault: Boolean(namedWork && !namedWork.default_id),
    createdBy: input.userId,
  });
  return id;
}

export async function moveChatDraft(
  db: DrizzleDb,
  threadId: ThreadId,
  workId: WorkId,
  requested?: DraftId,
): Promise<boolean> {
  const tx = currentDrizzleDb(db);
  const [row] = await tx.execute<{
    draft_id: DraftId;
    draft_work: WorkId | null;
    dest: WorkId | null;
    project_id: ProjectId;
    created_by: UserId;
    shared: boolean;
  }>(sql`
    SELECT t.draft_id, d.work_id AS draft_work, CASE WHEN w.is_no_work THEN NULL ELSE w.id END AS dest,
      t.project_id, t.created_by_user_id AS created_by,
      EXISTS (SELECT 1 FROM threads o WHERE o.draft_id = t.draft_id AND o.id <> t.id) AS shared
    FROM threads t JOIN drafts d ON d.id = t.draft_id, works w
    WHERE t.id = ${threadId}::uuid AND w.id = ${workId}::uuid
  `);
  if (!row) throw new Error("A chat draft move needs an existing chat and Work");
  if (row.draft_work === row.dest && (!requested || !row.dest)) return false;
  requireWriteKeys({ projects: [row.project_id] });
  // Moving the only chat naming a No Work draft must not strand its pending edits.
  const carried = !row.draft_work && !!row.dest && !row.shared;
  if (carried) {
    await tx.update(drafts).set({ workId: row.dest }).where(eq(drafts.id, row.draft_id));
    if (!requested) return true;
  }
  const draftId = await resolveChatDraft(db, {
    workId,
    projectId: row.project_id,
    userId: row.created_by,
    intent: requested ? { kind: "pick", draftId: requested } : { kind: "workDefault" },
  });
  if (draftId !== row.draft_id)
    await tx.update(threads).set({ draftId }).where(eq(threads.id, threadId));
  return carried;
}
