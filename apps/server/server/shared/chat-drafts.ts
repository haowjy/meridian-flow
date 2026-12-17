import {
  type DraftId,
  newDraftId,
  type ProjectId,
  type ScratchOwnerId,
  type UserId,
  type WorkId,
} from "@meridian/contracts";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import { matchDraftReference, modelDraftLabel, type WorkDraft } from "@meridian/contracts/drafts";
import { drafts, works } from "@meridian/database/schema";
import { and, asc, eq, isNull, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb, requireWriteKeys } from "./drizzle-transaction.js";

export type OwnerFate = ClosedOwnerWhy | "purged" | null;
export type OwnerRequest = { draftId: DraftId } | { scratchOwner: ScratchOwnerId };
type WriteOwner = { projectId: string } & (OwnerRequest | { threadId: string; turnId: string });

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
      ? sql`SELECT w.archived_at, w.deleted_at AS work_deleted_at, NULL::timestamptz AS draft_deleted_at
          FROM works w WHERE w.id = ${input.scratchOwner.workId}::uuid AND w.project_id = ${project}`
      : "threadId" in input
        ? // A reply writes where its turn was pinned, not where the chat points now.
          sql`SELECT w.archived_at, w.deleted_at AS work_deleted_at, d.deleted_at AS draft_deleted_at
            FROM threads chat
            LEFT JOIN turns reply ON reply.id = ${input.turnId}::uuid AND reply.thread_id = chat.id
            LEFT JOIN drafts d ON d.id = reply.draft_id
            LEFT JOIN thread_works tw ON tw.thread_id = chat.id AND tw.is_primary = true
            LEFT JOIN works w ON w.id = COALESCE(d.work_id, reply.work_id, tw.work_id)
            WHERE chat.id = ${input.threadId}::uuid AND chat.project_id = ${project}`
        : sql`SELECT w.archived_at, w.deleted_at AS work_deleted_at, d.deleted_at AS draft_deleted_at
            FROM drafts d JOIN works w ON w.id = d.work_id
            WHERE d.project_id = ${project} AND d.id = ${"draftId" in input ? input.draftId : null}`;
  const [row] = await dbNow.execute<{
    archived_at: Date | null;
    work_deleted_at: Date | null;
    draft_deleted_at: Date | null;
  }>(owner);
  if (!row) return "purged";
  if (row.work_deleted_at !== null) return "work_deleted";
  if (row.draft_deleted_at !== null) return "draft_deleted";
  if (row.archived_at !== null) return "work_archived";
  return null;
}

export function lineageHasLiveMember(rootThreadId: string | SQLWrapper) {
  return sql<boolean>`EXISTS (SELECT 1 FROM threads member WHERE member.root_thread_id = ${rootThreadId} AND member.deleted_at IS NULL)`;
}

export function draftHandleSql() {
  return sql<
    string | null
  >`(SELECT w.handle FROM works w WHERE w.id = ${drafts}.${sql.identifier("work_id")})`;
}

export function workLowestDraftSql(): SQL<DraftId | null> {
  return sql<DraftId | null>`(SELECT dd.id FROM drafts dd
    WHERE dd.work_id = ${works}.${sql.identifier("id")} AND dd.deleted_at IS NULL
    ORDER BY dd.number ASC LIMIT 1)`;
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
 * How a new chat gets its write target inside a named Work.
 * A No Work chat always resolves to `null`.
 * - `DraftId`: use it if it is a living draft of the named Work; otherwise settle to `null`.
 * - `null`: Auto-apply (no draft).
 * - `{ kind: "fresh" }`: mint a new draft in the named Work (e.g. `spawn({ draft: "new" })`).
 */
export type ChatDraftIntent = DraftId | null | { kind: "fresh" };

export type DraftReferenceResolution =
  | { kind: "auto" }
  | { kind: "no_work" }
  | { kind: "fresh"; intent: { kind: "fresh" }; currentLabel: string | null }
  | {
      kind: "matched";
      intent: DraftId;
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
  const workId = input.workId;
  const [work] = workId
    ? await currentDrizzleDb(db)
        .select({ isNoWork: works.isNoWork })
        .from(works)
        .where(eq(works.id, workId))
    : [];
  const workDrafts = workId && work && !work.isNoWork ? await workDraftSummaries(db, workId) : null;
  const match = matchDraftReference(input.reference, workDrafts ?? []);
  if (match.kind === "auto") return { kind: "auto" };
  if (workDrafts === null) return { kind: "no_work" };
  const current = workDrafts.find((draft) => draft.id === input.currentDraftId) ?? null;
  const currentLabel = current ? modelDraftLabel(current) : null;
  if (match.kind === "fresh") {
    return { kind: "fresh", intent: { kind: "fresh" }, currentLabel };
  }
  if (match.kind === "matched") {
    return {
      kind: "matched",
      intent: match.draft.id,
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

export type DraftCreationNotifier = {
  liveChangedUnder(draftIds: readonly string[]): void;
};

const workDraftColumns = {
  id: drafts.id,
  workId: drafts.workId,
  number: drafts.number,
  name: drafts.name,
  pendingDocumentCount: drafts.pendingDocumentCount,
  pendingFolderCount: drafts.pendingFolderCount,
  createdAt: drafts.createdAt,
};

function formatWorkDraft(row: Omit<WorkDraft, "createdAt"> & { createdAt: Date }): WorkDraft {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

/**
 * Single owner for inserting a draft row and notifying clients via `workProjection.liveChangedUnder`.
 * Every draft-creation path (`workDrafts.create`, `setPlacement`, `resolveChatDraft`,
 * `resolveOrCreateWorkDraft`) routes through this function.
 */
export async function insertWorkDraft(
  db: DrizzleDb,
  input: {
    projectId: ProjectId | string;
    workId: WorkId;
    userId: UserId | string;
    draftId?: DraftId;
    name?: string | null;
    notify?: DraftCreationNotifier;
  },
): Promise<WorkDraft | null> {
  requireWriteKeys({ projects: [input.projectId] });
  const tx = currentDrizzleDb(db);
  const [work] = await tx
    .select({ projectId: works.projectId, isNoWork: works.isNoWork })
    .from(works)
    .where(and(eq(works.id, input.workId), eq(works.projectId, input.projectId as ProjectId)));
  if (!work || work.isNoWork) return null;
  const id = input.draftId ?? newDraftId();
  const [existing] = await tx
    .select(workDraftColumns)
    .from(drafts)
    .where(and(eq(drafts.id, id), eq(drafts.workId, input.workId), isNull(drafts.deletedAt)));
  if (existing) return formatWorkDraft(existing);
  const inserted = await tx
    .insert(drafts)
    .values({
      id,
      projectId: work.projectId,
      workId: input.workId,
      name: input.name ?? null,
      createdBy: input.userId as UserId,
    })
    .onConflictDoNothing()
    .returning(workDraftColumns);
  const row =
    inserted[0] ??
    (
      await tx
        .select(workDraftColumns)
        .from(drafts)
        .where(and(eq(drafts.id, id), eq(drafts.workId, input.workId), isNull(drafts.deletedAt)))
    )[0];
  if (!row) return null;
  if (inserted.length > 0) input.notify?.liveChangedUnder([row.id]);
  return formatWorkDraft(row);
}

export async function resolveChatDraft(
  db: DrizzleDb,
  input: {
    workId?: string | null;
    projectId: ProjectId;
    userId: UserId;
    intent: ChatDraftIntent;
    notify?: DraftCreationNotifier;
  },
): Promise<DraftId | null> {
  const { intent } = input;
  if (intent === null || !input.workId) return null;
  const tx = currentDrizzleDb(db);
  const [work] = await tx
    .select({ id: works.id, isNoWork: works.isNoWork })
    .from(works)
    .where(and(eq(works.id, input.workId as WorkId), eq(works.projectId, input.projectId)));
  if (!work || work.isNoWork) return null;
  if (typeof intent === "string") {
    const [existing] = await tx
      .select({ id: drafts.id, workId: drafts.workId, deletedAt: drafts.deletedAt })
      .from(drafts)
      .where(eq(drafts.id, intent));
    return existing && existing.workId === work.id && !existing.deletedAt ? existing.id : null;
  }
  const created = await insertWorkDraft(db, {
    projectId: input.projectId,
    workId: work.id,
    userId: input.userId,
    notify: input.notify,
  });
  return created?.id ?? null;
}

/**
 * Lazily resolve or create the lowest-numbered living draft for a named Work.
 * Used only by archived-Work arrivals, `ask` writes, and DOCX tracked-changes import.
 */
export async function resolveOrCreateWorkDraft(
  db: DrizzleDb,
  input: {
    workId: WorkId;
    projectId: ProjectId;
    userId: UserId;
    notify?: DraftCreationNotifier;
  },
): Promise<DraftId | null> {
  requireWriteKeys({ projects: [input.projectId] });
  const tx = currentDrizzleDb(db);
  const [work] = await tx
    .select({ id: works.id, isNoWork: works.isNoWork })
    .from(works)
    .where(and(eq(works.id, input.workId), eq(works.projectId, input.projectId)));
  if (!work || work.isNoWork) return null;
  const [existing] = await tx
    .select({ id: drafts.id })
    .from(drafts)
    .where(and(eq(drafts.workId, work.id), isNull(drafts.deletedAt)))
    .orderBy(asc(drafts.number))
    .limit(1);
  if (existing) return existing.id;
  const created = await insertWorkDraft(db, {
    projectId: input.projectId,
    workId: work.id,
    userId: input.userId,
    notify: input.notify,
  });
  return created?.id ?? null;
}
