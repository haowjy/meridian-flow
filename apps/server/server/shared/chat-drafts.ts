import {
  type DraftId,
  newDraftId,
  type ProjectId,
  type ScratchOwnerId,
  type ThreadId,
  type UserId,
  type WorkId,
} from "@meridian/contracts";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import { matchDraftReference, modelDraftLabel, type WorkDraft } from "@meridian/contracts/drafts";
import { type AiWriteMode, settledWriteMode, workLifecycleState } from "@meridian/contracts/works";
import { drafts, threadInboxMessages, threads, works } from "@meridian/database/schema";
import { and, asc, eq, isNull, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb, requireWriteKeys } from "./drizzle-transaction.js";

export type OwnerFate = ClosedOwnerWhy | "purged" | null;
export type OwnerRequest = { draftId: DraftId } | { scratchOwner: ScratchOwnerId };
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
      ? sql`SELECT w.archived_at, w.deleted_at
          FROM works w WHERE w.id = ${input.scratchOwner.workId}::uuid AND w.project_id = ${project}`
      : "threadId" in input
        ? sql`SELECT w.archived_at, COALESCE(d.deleted_at, w.deleted_at) AS deleted_at
            FROM threads chat
            LEFT JOIN drafts d ON d.id = chat.draft_id
            LEFT JOIN works w ON w.id = d.work_id
            WHERE chat.id = ${input.threadId}::uuid AND chat.project_id = ${project}`
        : sql`SELECT w.archived_at, COALESCE(d.deleted_at, w.deleted_at) AS deleted_at
            FROM drafts d JOIN works w ON w.id = d.work_id
            WHERE d.project_id = ${project} AND d.id = ${"draftId" in input ? input.draftId : null}`;
  const [row] = await dbNow.execute<{
    archived_at: Date | null;
    deleted_at: Date | null;
  }>(owner);
  if (!row) return "purged";
  const state = workLifecycleState({ archivedAt: row.archived_at, deletedAt: row.deleted_at });
  return state === "active" ? null : state === "archived" ? "work_archived" : "work_deleted";
}

export function lineageHasLiveMember(rootThreadId: string | SQLWrapper) {
  return sql<boolean>`EXISTS (SELECT 1 FROM threads member WHERE member.root_thread_id = ${rootThreadId} AND member.deleted_at IS NULL)`;
}

export function draftHandleSql() {
  return sql<
    string | null
  >`(SELECT w.handle FROM works w WHERE w.id = ${drafts}.${sql.identifier("work_id")})`;
}

export function workDefaultDraftSql(): SQL<DraftId | null> {
  return sql<DraftId | null>`(SELECT dd.id FROM drafts dd
    WHERE dd.work_id = ${works}.${sql.identifier("id")} AND dd.is_default)`;
}

export type WorkDraftSummary = Pick<
  WorkDraft,
  "id" | "number" | "name" | "pendingDocumentCount" | "pendingFolderCount"
>;

const draftSummaryColumns = {
  id: drafts.id,
  number: drafts.number,
  name: drafts.name,
  pendingDocumentCount: drafts.pendingDocumentCount,
  pendingFolderCount: drafts.pendingFolderCount,
};

export async function workDraftSummaries(
  db: DrizzleDb,
  workId: WorkId,
): Promise<WorkDraftSummary[]> {
  return currentDrizzleDb(db)
    .select(draftSummaryColumns)
    .from(drafts)
    .where(and(eq(drafts.workId, workId), isNull(drafts.deletedAt)))
    .orderBy(asc(drafts.number));
}

export async function readDraftLabel(db: DrizzleDb, draftId: DraftId): Promise<string> {
  const [draft] = await currentDrizzleDb(db)
    .select({ number: drafts.number, name: drafts.name })
    .from(drafts)
    .where(eq(drafts.id, draftId));
  if (!draft) throw new Error(`Draft not found: ${draftId}`);
  return modelDraftLabel(draft);
}

/**
 * How a new or moved chat gets its draft inside a named Work.
 * A No Work chat never names a draft and always resolves to `null`.
 * - `use`: reuse `draftId` if it is a live draft of the named Work; otherwise the Work's default.
 * - `fresh`: always mint a new draft in the named Work (e.g. `draft: "new"` subagent).
 * - `workDefault`: the named Work's default draft.
 */
export type ChatDraftIntent =
  | { kind: "use"; draftId: DraftId }
  | { kind: "fresh" }
  | { kind: "workDefault" };

export type DraftReferenceResolution =
  | { kind: "no_work" }
  | { kind: "fresh"; intent: { kind: "fresh" }; currentLabel: string | null }
  | {
      kind: "matched";
      intent: { kind: "use"; draftId: DraftId };
      draft: WorkDraftSummary;
      draftLabel: string;
      currentLabel: string | null;
    }
  | {
      kind: "ambiguous";
      requested: string;
      matches: string[];
      currentLabel: string | null;
    }
  | {
      kind: "not_found";
      requested: string;
      draftLabels: string[];
      currentLabel: string | null;
    };

export async function resolveDraftReference(
  db: DrizzleDb,
  input: {
    workId: WorkId | null | undefined;
    currentDraftId: DraftId | null;
    reference: string | number;
  },
): Promise<DraftReferenceResolution> {
  if (!input.workId) return { kind: "no_work" };
  const [work] = await currentDrizzleDb(db)
    .select({ isNoWork: works.isNoWork })
    .from(works)
    .where(eq(works.id, input.workId));
  if (!work || work.isNoWork) return { kind: "no_work" };
  const workDrafts = await workDraftSummaries(db, input.workId);
  const current = workDrafts.find((draft) => draft.id === input.currentDraftId) ?? null;
  const currentLabel = current ? modelDraftLabel(current) : null;
  const match = matchDraftReference(input.reference, workDrafts);
  if (match.kind === "fresh") {
    return { kind: "fresh", intent: { kind: "fresh" }, currentLabel };
  }
  if (match.kind === "matched") {
    return {
      kind: "matched",
      intent: { kind: "use", draftId: match.draft.id },
      draft: match.draft,
      draftLabel: modelDraftLabel(match.draft),
      currentLabel,
    };
  }
  if (match.kind === "ambiguous") {
    return {
      kind: "ambiguous",
      requested: String(input.reference),
      matches: match.matches.map(modelDraftLabel),
      currentLabel,
    };
  }
  return {
    kind: "not_found",
    requested: String(input.reference),
    draftLabels: workDrafts.map(modelDraftLabel),
    currentLabel,
  };
}

export async function resolveChatDraft(
  db: DrizzleDb,
  input: {
    workId?: string | null;
    projectId: ProjectId;
    userId: UserId;
    intent: ChatDraftIntent;
  },
): Promise<DraftId | null> {
  const tx = currentDrizzleDb(db);
  const [work] = input.workId
    ? await tx.execute<{ id: WorkId; is_no_work: boolean; default_id: DraftId | null }>(sql`
    SELECT w.id, w.is_no_work, (SELECT d.id FROM drafts d WHERE d.work_id = w.id AND d.is_default) AS default_id
    FROM works w WHERE w.id = ${input.workId}::uuid AND w.project_id = ${input.projectId}::uuid`)
    : [];
  const namedWork = work && !work.is_no_work ? work : null;
  if (!namedWork) return null;
  const { intent } = input;
  if (intent.kind === "use") {
    const [existing] = await tx
      .select({ id: drafts.id, workId: drafts.workId, deletedAt: drafts.deletedAt })
      .from(drafts)
      .where(eq(drafts.id, intent.draftId));
    if (existing && existing.workId === namedWork.id && !existing.deletedAt) return existing.id;
  }
  if (intent.kind !== "fresh" && namedWork.default_id) return namedWork.default_id;
  const id = newDraftId();
  await tx.insert(drafts).values({
    id,
    projectId: input.projectId,
    workId: namedWork.id,
    isDefault: !namedWork.default_id,
    createdBy: input.userId,
  });
  return id;
}

async function clearQueuedWriteModeControls(tx: DrizzleDb, threadId: ThreadId): Promise<void> {
  await tx
    .update(threadInboxMessages)
    .set({ deliveredAt: sql`now()` })
    .where(
      and(
        eq(threadInboxMessages.threadId, threadId),
        eq(threadInboxMessages.intent, "control"),
        sql`${threadInboxMessages.body}->>'kind' = 'write_mode'`,
        isNull(threadInboxMessages.deliveredAt),
        isNull(threadInboxMessages.handedBackBy),
      ),
    );
}

export async function moveChatDraft(
  db: DrizzleDb,
  threadId: ThreadId,
  workId: WorkId,
  intent: ChatDraftIntent = { kind: "workDefault" },
): Promise<void> {
  const tx = currentDrizzleDb(db);
  const [row] = await tx.execute<{
    draft_id: DraftId | null;
    draft_work: WorkId | null;
    dest: WorkId | null;
    dest_mode: AiWriteMode;
    ai_write_mode: AiWriteMode;
    project_id: ProjectId;
    created_by: UserId;
  }>(sql`
    SELECT t.draft_id, d.work_id AS draft_work,
      CASE WHEN w.is_no_work THEN NULL ELSE w.id END AS dest,
      w.default_ai_write_mode AS dest_mode,
      t.ai_write_mode,
      t.project_id, t.created_by_user_id AS created_by
    FROM threads t LEFT JOIN drafts d ON d.id = t.draft_id, works w
    WHERE t.id = ${threadId}::uuid AND w.id = ${workId}::uuid
  `);
  if (!row) throw new Error("A chat draft move needs an existing chat and Work");
  if (row.draft_work === row.dest && (intent.kind === "workDefault" || !row.dest)) return;
  requireWriteKeys({ projects: [row.project_id] });
  if (!row.dest) {
    await tx
      .update(threads)
      .set({ draftId: null, aiWriteMode: "direct" })
      .where(eq(threads.id, threadId));
    await clearQueuedWriteModeControls(tx, threadId);
    return;
  }
  const draftId = await resolveChatDraft(db, {
    workId,
    projectId: row.project_id,
    userId: row.created_by,
    intent,
  });
  const set: Partial<typeof threads.$inferInsert> = {};
  if (draftId !== row.draft_id) set.draftId = draftId;
  // Choosing a specific draft (named or new) means writing into it.
  const nextMode =
    intent.kind === "use" || intent.kind === "fresh"
      ? settledWriteMode("draft", draftId)
      : !row.draft_id
        ? settledWriteMode(row.dest_mode, draftId)
        : undefined;
  if (nextMode !== undefined && nextMode !== row.ai_write_mode) {
    set.aiWriteMode = nextMode;
  }
  if (Object.keys(set).length > 0) {
    await tx.update(threads).set(set).where(eq(threads.id, threadId));
  }
  if (nextMode !== undefined) {
    await clearQueuedWriteModeControls(tx, threadId);
  }
}
