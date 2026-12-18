import { GENERIC_SUBAGENT_NAME } from "@meridian/contracts/agents";
import type { ProjectId, ThreadId, UserId, WorkId } from "@meridian/contracts/runtime";
import type {
  ChatState,
  PromptBake,
  SpawnStatus,
  Thread,
  ThreadKind,
} from "@meridian/contracts/threads";
import { formatThreadRef, NEUTRAL_CHAT_STATE } from "@meridian/contracts/threads";
import * as schema from "@meridian/database/schema";
import { and, asc, desc, eq, getTableColumns, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  type ChatDraftIntent,
  type DraftCreationNotifier,
  resolveChatDraft,
} from "../../../../shared/chat-drafts.js";
import {
  currentDrizzleDb,
  type DrizzleDatabase,
  type DrizzleDb,
  runInDrizzleTransaction,
} from "../../../../shared/drizzle-transaction.js";
import { allocateHandleNumber } from "../../../../shared/handle-counter.js";
import { memberRoleSql } from "../../../../shared/space-membership.js";
import { chatVisibleToSql } from "../../../../shared/space-visibility.js";
import { lockThreadForMutation } from "../../../../shared/thread-work-lock.js";
import type { LineageScratchLifecycle } from "../../../context/index.js";
import { normalizeThreadCreate } from "../../domain/thread-create.js";
import { buildDerivedPrimaryThreadRow } from "../../domain/thread-create-derived-primary.js";
import { buildSubagentThreadRow } from "../../domain/thread-create-subagent.js";
import { toThreadListItem } from "../../domain/thread-list-projection.js";
import type {
  ChatHintPublisher,
  ChatStateReader,
  CreateThreadInput,
  DerivedPrimaryThreadFactory,
  PromptBakeContent,
  SubagentThreadFactory,
  ThreadChild,
  ThreadRepository,
  UpdateSpawnLifecycleInput,
} from "../../ports/repositories.js";
import { NOOP_CHAT_HINT_PUBLISHER } from "./chat-hint-publisher.js";
import { createDrizzleChatStateReader } from "./chat-state-reader.js";
import { mapThread } from "./mappers.js";
import { findPromptBakeById, insertPromptBake } from "./prompt-bake-repository.js";
import { readableChatSql, visibleConnectedAppChatSql } from "./visible-conversation-sql.js";
import { workAssociationCandidatesSql } from "./work-association-candidates-sql.js";

// Drizzle strips table qualifiers in RETURNING; use sql.identifier for the outer table reference
const agentDefinitionRevisionId = sql<string | null>`(
  SELECT ${schema.threadAgentBindings.definitionRevisionId}
  FROM ${schema.threadAgentBindings}
  WHERE ${schema.threadAgentBindings.threadId} = ${schema.threads}.${sql.identifier("id")}
)`;

const agentName = sql<string | null>`(
  SELECT
    CASE
      WHEN ${schema.threadAgentBindings.definitionRevisionId} IS NULL
        THEN CASE WHEN ${schema.threads}.kind = 'subagent' THEN ${GENERIC_SUBAGENT_NAME} END
      ELSE COALESCE(
        ${schema.agentDefinitionRevisions.definition}->'metadata'->>'name',
        ${schema.agentDefinitionRevisions.slug}
      )
    END
  FROM ${schema.threadAgentBindings}
  LEFT JOIN ${schema.agentDefinitionRevisions}
    ON ${schema.agentDefinitionRevisions.id} = ${schema.threadAgentBindings.definitionRevisionId}
  WHERE ${schema.threadAgentBindings.threadId} = ${schema.threads}.${sql.identifier("id")}
)`;

const threadColumns = {
  ...getTableColumns(schema.threads),
  agentDefinitionRevisionId,
  agentName,
};

type ThreadListRow = typeof schema.threads.$inferSelect & {
  workId: string | null;
  workTitle: string | null;
};

function mapThreadListRow(row: ThreadListRow, chatState: ChatState) {
  return toThreadListItem({
    thread: mapThread(row),
    workTitle: row.workTitle,
    chatState,
  });
}

function threadListSelect() {
  return {
    ...threadColumns,
    workId: schema.threadWorks.workId,
    workTitle: schema.works.name,
  };
}

function primaryThreadWorksJoin() {
  return and(
    eq(schema.threadWorks.threadId, schema.threads.id),
    eq(schema.threadWorks.isPrimary, true),
  );
}

export async function writeThreadCostUpdate(
  db: DrizzleDb,
  id: ThreadId,
  deltaCostUsd: string,
  turnCountIncrement = 0,
) {
  const [row] = await currentDrizzleDb(db)
    .update(schema.threads)
    .set({
      totalCostUsd: sql`${schema.threads.totalCostUsd} + ${deltaCostUsd}::numeric`,
      turnCount: sql`${schema.threads.turnCount} + ${turnCountIncrement}`,
      updatedAt: new Date(),
    })
    .where(eq(schema.threads.id, id))
    .returning({ id: schema.threads.id });
  if (!row) throw new Error(`Thread not found: ${id}`);
}

export async function writeThreadCostRecompute(db: DrizzleDb, id: ThreadId) {
  const activeDb = currentDrizzleDb(db);
  const [aggregate] = await activeDb
    .select({
      totalCostUsd: sql<string>`COALESCE(SUM(${schema.modelResponses.costUsd}), 0)::numeric(12,6)`,
    })
    .from(schema.modelResponses)
    .innerJoin(schema.turns, eq(schema.modelResponses.turnId, schema.turns.id))
    .where(eq(schema.turns.threadId, id));
  const [row] = await activeDb
    .update(schema.threads)
    .set({
      totalCostUsd: aggregate?.totalCostUsd ?? "0",
      updatedAt: new Date(),
    })
    .where(eq(schema.threads.id, id))
    .returning({ id: schema.threads.id });
  if (!row) throw new Error(`Thread not found: ${id}`);
}

async function insertThreadRow(
  db: DrizzleDatabase,
  values: Omit<typeof schema.threads.$inferInsert, "ref" | "kind" | "draftId"> & {
    kind: ThreadKind;
  },
  options: {
    ignoreIdConflict?: boolean;
    workId?: string | null;
    draftIntent: ChatDraftIntent;
    workProjection?: DraftCreationNotifier;
  },
) {
  return runInDrizzleTransaction(
    db,
    { label: "thread.insert", writeKeys: { projects: [values.projectId] } },
    async () => {
      const activeDb = currentDrizzleDb(db);
      if (options.ignoreIdConflict && values.id) {
        const [existing] = await activeDb
          .select({ id: schema.threads.id })
          .from(schema.threads)
          .where(eq(schema.threads.id, values.id));
        if (existing) return undefined;
      }
      const n = await allocateHandleNumber(activeDb, values.projectId as ProjectId, "thread");
      const ref = formatThreadRef(values.kind, n);
      const draftId = await resolveChatDraft(db, {
        workId: options.workId,
        projectId: values.projectId,
        userId: values.createdByUserId,
        intent: options.draftIntent,
        notify: options.workProjection,
      });
      const { threads } = schema;
      const visibility =
        values.rootThreadId && values.rootThreadId !== values.id
          ? sql`(select ${threads.visibility} from ${threads} where ${threads.id} = ${values.rootThreadId})`
          : "private";
      const insert = activeDb.insert(threads).values({
        ...values,
        draftId,
        ref,
        visibility,
      });
      const [created] = options.ignoreIdConflict
        ? await insert.onConflictDoNothing({ target: schema.threads.id }).returning(threadColumns)
        : await insert.returning(threadColumns);
      return created;
    },
  );
}

export function createDrizzleThreadRepository(
  db: DrizzleDatabase,
  options: {
    chatStateReader?: ChatStateReader;
    lineageScratch: LineageScratchLifecycle;
    chatHints?: ChatHintPublisher;
    workProjection?: DraftCreationNotifier;
  },
): ThreadRepository & SubagentThreadFactory & DerivedPrimaryThreadFactory {
  const chatStateReader = options.chatStateReader ?? createDrizzleChatStateReader(db);
  const lineageScratch = options.lineageScratch;
  const chatHints = options.chatHints ?? NOOP_CHAT_HINT_PUBLISHER;
  const workProjection = options.workProjection;
  return {
    async create(input: CreateThreadInput) {
      const normalized = normalizeThreadCreate(input);
      const threadId = input.id ?? crypto.randomUUID();
      const row = await insertThreadRow(
        db,
        {
          id: threadId,
          projectId: input.projectId as ProjectId,
          createdByUserId: input.userId as string,
          kind: normalized.kind,
          modelOverride: input.overrides?.model ?? null,
          effortOverride: input.overrides?.effort ?? null,
          title: normalized.title,
          parentThreadId: normalized.parentThreadId,
          rootThreadId: threadId,
          spawnStatus: normalized.spawnStatus,
          spawnDepth: normalized.spawnDepth,
          metadata: input.metadata ?? null,
        },
        {
          workId: input.workId,
          draftIntent: input.draftId ?? null,
          workProjection,
        },
      );
      if (!row) throw new Error("Failed to create thread");
      chatHints.publishChatRow(row.id as ThreadId);
      return mapThread({ ...row, workId: input.workId ?? null });
    },
    async createSubagent(input) {
      const thread = buildSubagentThreadRow(input);
      const row = await insertThreadRow(
        db,
        {
          id: thread.id,
          projectId: thread.projectId as ProjectId,
          createdByUserId: thread.userId,
          kind: thread.kind,
          title: thread.title ?? "",
          initialPromptBakeId: thread.initialPromptBakeId ?? null,
          parentThreadId: thread.parentThreadId,
          rootThreadId: thread.rootThreadId,
          originTurnId: input.originTurnId,
          originType: "spawn",
          spawnStatus: thread.spawnStatus,
          spawnDepth: thread.spawnDepth,
        },
        { workId: thread.workId, draftIntent: input.draftIntent, workProjection },
      );
      if (!row) throw new Error("Failed to create subagent thread");
      chatHints.publishChatRow(row.id as ThreadId);
      return mapThread({ ...row, workId: thread.workId });
    },
    async createDerivedPrimary(input) {
      const thread = buildDerivedPrimaryThreadRow(input);
      const row = await insertThreadRow(
        db,
        {
          id: thread.id,
          projectId: thread.projectId as ProjectId,
          createdByUserId: thread.userId,
          kind: "primary",
          title: thread.title ?? "",
          initialPromptBakeId: thread.initialPromptBakeId ?? null,
          parentThreadId: thread.parentThreadId,
          rootThreadId: thread.rootThreadId,
          originTurnId: thread.originTurnId,
          originType: thread.originType,
          spawnDepth: thread.spawnDepth,
          modelOverride: thread.overrides.model,
          effortOverride: thread.overrides.effort,
        },
        {
          ignoreIdConflict: true,
          workId: thread.workId,
          draftIntent: input.draftIntent,
          workProjection,
        },
      );
      if (row) {
        chatHints.publishChatRow(row.id as ThreadId);
        return { thread: mapThread({ ...row, workId: thread.workId }), created: true };
      }
      const existing = await this.findByIdIncludingDeleted(input.id);
      if (!existing) throw new Error("Derived thread ID conflict disappeared");
      const { project: _project, ...existingThread } = existing;
      return { thread: existingThread, created: false };
    },
    async updateSpawnLifecycle(id, input: UpdateSpawnLifecycleInput) {
      const [row] = await currentDrizzleDb(db)
        .update(schema.threads)
        .set({
          spawnStatus: input.spawnStatus,
          updatedAt: new Date(),
        })
        .where(eq(schema.threads.id, id))
        .returning(threadColumns);
      if (!row) throw new Error(`Thread not found: ${id}`);
      chatHints.publishChatRow(row.id as ThreadId);
      const primary = await currentDrizzleDb(db)
        .select({ workId: schema.threadWorks.workId })
        .from(schema.threadWorks)
        .where(and(eq(schema.threadWorks.threadId, id), eq(schema.threadWorks.isPrimary, true)))
        .limit(1);
      return mapThread({ ...row, workId: primary[0]?.workId ?? null });
    },
    async findById(id: ThreadId) {
      const [row] = await currentDrizzleDb(db)
        .select({
          ...threadColumns,
          workId: schema.threadWorks.workId,
        })
        .from(schema.threads)
        .innerJoin(schema.projects, eq(schema.threads.projectId, schema.projects.id))
        .leftJoin(schema.threadWorks, primaryThreadWorksJoin())
        .where(
          and(
            eq(schema.threads.id, id),
            isNull(schema.threads.deletedAt),
            isNull(schema.projects.deletedAt),
          ),
        );
      return row ? mapThread(row) : null;
    },
    async findByIdIncludingDeleted(id: ThreadId, actorUserId?: UserId) {
      const [row] = await currentDrizzleDb(db)
        .select({
          ...threadColumns,
          workId: schema.threadWorks.workId,
          project: {
            userId: schema.projects.userId,
            deletedAt: schema.projects.deletedAt,
            role: actorUserId ? memberRoleSql(schema.projects.id, actorUserId) : sql<null>`null`,
          },
        })
        .from(schema.threads)
        .innerJoin(schema.projects, eq(schema.threads.projectId, schema.projects.id))
        .leftJoin(schema.threadWorks, primaryThreadWorksJoin())
        .where(eq(schema.threads.id, id));
      return row
        ? {
            ...mapThread(row),
            project: {
              userId: row.project.userId,
              role: row.project.role,
              deletedAt: row.project.deletedAt?.toISOString() ?? null,
            },
          }
        : null;
    },
    async findReadableByRef(reader, ref) {
      const [row] = await currentDrizzleDb(db)
        .select({
          ...threadColumns,
          workId: schema.threadWorks.workId,
        })
        .from(schema.threads)
        .leftJoin(schema.threadWorks, primaryThreadWorksJoin())
        .where(and(eq(schema.threads.ref, ref), readableChatSql({ thread: "threads", ...reader })));
      return row ? mapThread(row) : null;
    },
    async findConnectedAppChat(userId, handle) {
      const [row] = await currentDrizzleDb(db)
        .select({
          ...threadColumns,
          workId: schema.threadWorks.workId,
        })
        .from(schema.threads)
        .leftJoin(schema.threadWorks, primaryThreadWorksJoin())
        .where(
          and(
            eq(schema.threads.createdByUserId, userId),
            sql`${schema.threads.metadata} ? 'mcpChangeLog'`,
            sql`${schema.threads.metadata}->'mcpChangeLog'->>'handle' = ${handle}`,
            readableChatSql({ thread: "threads", projectId: sql`threads.project_id`, userId }),
          ),
        );
      return row ? mapThread(row) : null;
    },
    async claimConnectedAppHandle(id, handle) {
      const rows = await currentDrizzleDb(db)
        .update(schema.threads)
        .set({
          metadata: sql`jsonb_set(${schema.threads.metadata}, '{mcpChangeLog,handle}', to_jsonb(${handle}::text), true)`,
        })
        .where(
          and(
            eq(schema.threads.id, id),
            sql`${schema.threads.metadata} ? 'mcpChangeLog'`,
            sql`NOT EXISTS (
              SELECT 1 FROM threads other
              WHERE other.created_by_user_id = threads.created_by_user_id
                AND other.metadata ? 'mcpChangeLog'
                AND other.metadata->'mcpChangeLog'->>'handle' = ${handle}
            )`,
          ),
        )
        .returning({ id: schema.threads.id });
      return rows.length > 0;
    },
    async findProjectIdByIdIncludingDeleted(id: ThreadId) {
      const [row] = await currentDrizzleDb(db)
        .select({ projectId: schema.threads.projectId })
        .from(schema.threads)
        .where(eq(schema.threads.id, id))
        .limit(1);
      return row?.projectId ?? null;
    },
    async lockByIdIncludingDeleted(id: ThreadId) {
      const activeDb = currentDrizzleDb(db);
      const locked = await lockThreadForMutation(db, id);
      if (!locked) return null;
      const [row] = await activeDb
        .select(threadColumns)
        .from(schema.threads)
        .where(eq(schema.threads.id, id))
        .limit(1);
      if (!row) return null;
      const [membership] = await activeDb
        .select({ workId: schema.threadWorks.workId })
        .from(schema.threadWorks)
        .where(and(eq(schema.threadWorks.threadId, id), eq(schema.threadWorks.isPrimary, true)))
        .limit(1);
      return {
        ...mapThread({ ...row, workId: membership?.workId ?? null }),
        deletedByWorkId: row.deletedByWorkId,
      };
    },
    async listByUser(userId: UserId) {
      const rows = await currentDrizzleDb(db)
        .select({
          ...threadColumns,
          workId: schema.threadWorks.workId,
        })
        .from(schema.threads)
        .innerJoin(schema.projects, eq(schema.threads.projectId, schema.projects.id))
        .leftJoin(schema.threadWorks, primaryThreadWorksJoin())
        .where(
          and(
            eq(schema.threads.createdByUserId, userId),
            isNull(schema.threads.deletedAt),
            isNull(schema.projects.deletedAt),
            visibleConnectedAppChatSql({
              activeLeafTurnId: schema.threads.activeLeafTurnId,
              metadata: schema.threads.metadata,
            }),
            chatVisibleToSql(schema.projects.id, userId, {
              visibility: schema.threads.visibility,
              createdByUserId: schema.threads.createdByUserId,
            }),
          ),
        )
        .orderBy(desc(schema.threads.updatedAt));
      return rows.map(mapThread);
    },
    async listByProject(projectId: ProjectId, actorUserId: UserId) {
      const rows = await currentDrizzleDb(db)
        .select(threadListSelect())
        .from(schema.threads)
        .innerJoin(schema.projects, eq(schema.threads.projectId, schema.projects.id))
        .leftJoin(schema.threadWorks, primaryThreadWorksJoin())
        .leftJoin(schema.works, eq(schema.threadWorks.workId, schema.works.id))
        .where(
          and(
            eq(schema.threads.projectId, projectId),
            eq(schema.threads.kind, "primary"),
            isNull(schema.threads.deletedAt),
            visibleConnectedAppChatSql({
              activeLeafTurnId: schema.threads.activeLeafTurnId,
              metadata: schema.threads.metadata,
            }),
            isNull(schema.projects.deletedAt),
            chatVisibleToSql(schema.projects.id, actorUserId, {
              visibility: schema.threads.visibility,
              createdByUserId: schema.threads.createdByUserId,
            }),
          ),
        )
        .orderBy(desc(schema.threads.updatedAt));
      const chatStates =
        rows.length > 0
          ? await chatStateReader.readMany(rows.map((row) => row.id as ThreadId))
          : null;
      return rows.map((row) =>
        mapThreadListRow(row, chatStates?.get(row.id as ThreadId) ?? NEUTRAL_CHAT_STATE),
      );
    },
    async listLineageChildren({ rootThreadId, parentIds, limit, after }) {
      const ids = sql.join(
        parentIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      const edges = sql`(
        SELECT id, parent_thread_id AS up_thread_id FROM threads
        WHERE parent_thread_id IN (${ids}) AND deleted_at IS NULL
        UNION ALL
        SELECT t.id, cut.thread_id AS up_thread_id FROM threads t
        JOIN turns cut ON cut.id = t.origin_turn_id
        WHERE t.root_thread_id = ${rootThreadId} AND t.origin_type IN ('fork','handoff')
          AND t.deleted_at IS NULL AND cut.thread_id IN (${ids})
      )`;
      const rows = await currentDrizzleDb(db)
        .select({
          ...threadColumns,
          workId: schema.threadWorks.workId,
          upThreadId: sql<ThreadId>`edges.up_thread_id`,
          cursorCreatedAt: sql<string>`to_char(${schema.threads.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          siblingCount: sql<number>`edges.sibling_count::int`,
        })
        .from(schema.threads)
        .innerJoin(
          sql`(SELECT *, count(*) OVER (PARTITION BY up_thread_id) AS sibling_count FROM ${edges} e) edges`,
          sql`edges.id = ${schema.threads.id}`,
        )
        .leftJoin(schema.threadWorks, primaryThreadWorksJoin())
        .where(
          and(
            eq(schema.threads.rootThreadId, rootThreadId),
            after
              ? sql`(${schema.threads.createdAt}, ${schema.threads.id}) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(desc(schema.threads.createdAt), desc(schema.threads.id))
        .limit(limit);
      return rows.map((row) => ({
        ...mapThread(row),
        createdAt: row.cursorCreatedAt,
        upThreadId: row.upThreadId,
        siblingCount: row.siblingCount,
      }));
    },
    async listSubtreeIds(threadId, spawnedByTurnId) {
      const roots = spawnedByTurnId
        ? sql`AND child.origin_turn_id IN (
            SELECT spawning.id FROM turns spawning
            JOIN turns cancelled ON cancelled.id = ${spawnedByTurnId}
            WHERE spawning.thread_id = ${threadId}
              AND (spawning.id = cancelled.id OR spawning.execution_id = cancelled.execution_id)
          )`
        : sql``;
      const rows = await currentDrizzleDb(db).execute(sql`
        WITH RECURSIVE subtree AS (
          SELECT child.id, 1 AS depth FROM threads child
          WHERE child.parent_thread_id = ${threadId} ${roots}
          UNION ALL
          SELECT child.id, subtree.depth + 1 FROM threads child
          JOIN subtree ON child.parent_thread_id = subtree.id
        )
        SELECT id FROM subtree ORDER BY depth, id
      `);
      return rows.map((row) => row.id as ThreadId);
    },
    async cancelRunningSpawns(threadIds) {
      if (threadIds.length === 0) return;
      const cancelled = await currentDrizzleDb(db)
        .update(schema.threads)
        .set({ spawnStatus: "cancelled" })
        .where(
          and(
            inArray(schema.threads.id, [...threadIds]),
            eq(schema.threads.originType, "spawn"),
            eq(schema.threads.spawnStatus, "running"),
          ),
        )
        .returning({ id: schema.threads.id });
      for (const row of cancelled) chatHints.publishChatRow(row.id as ThreadId);
    },
    async listChildren(threadId: ThreadId) {
      const rows = await currentDrizzleDb(db)
        .select({
          id: schema.threads.id,
          parentThreadId: schema.threads.parentThreadId,
          ref: schema.threads.ref,
          title: schema.threads.title,
          agentName,
          spawnStatus: schema.threads.spawnStatus,
          originTurnId: schema.threads.originTurnId,
        })
        .from(schema.threads)
        .where(
          and(
            eq(schema.threads.parentThreadId, threadId),
            eq(schema.threads.kind, "subagent"),
            isNull(schema.threads.deletedAt),
          ),
        )
        .orderBy(asc(schema.threads.createdAt), asc(schema.threads.id));
      return rows.map(
        (row): ThreadChild => ({
          id: row.id,
          parentThreadId: row.parentThreadId,
          ref: row.ref,
          title: row.title === "" ? null : row.title,
          agentName: row.agentName ?? null,
          spawnStatus: row.spawnStatus as SpawnStatus | null,
          originTurnId: row.originTurnId ?? null,
        }),
      );
    },
    async listRecentByWork(
      projectId: ProjectId,
      workId: WorkId,
      limit: number,
      actorUserId: UserId,
    ) {
      const boundedLimit = Math.max(0, Math.min(Math.trunc(limit), 50));
      if (boundedLimit === 0) return [];
      const rows = await currentDrizzleDb(db).execute(sql`
        WITH candidates AS (${workAssociationCandidatesSql({
          projectId,
          workId,
          sortColumn: sql`t.updated_at`,
          afterSortAt: null,
          afterThreadId: null,
          limit: boundedLimit,
          actorUserId,
        })})
        SELECT t.title,
          to_char(t.updated_at AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_exact
        FROM candidates JOIN threads t ON t.id = candidates.thread_id
        ORDER BY t.updated_at DESC, t.id DESC
      `);
      return Array.from(
        rows as unknown as Iterable<{
          title: string | null;
          updated_at_exact: string;
        }>,
      ).map((row) => ({
        title: row.title,
        updatedAt: row.updated_at_exact,
      }));
    },
    async updateTitle(id, title) {
      const [row] = await currentDrizzleDb(db)
        .update(schema.threads)
        .set({ title, updatedAt: new Date() })
        .where(eq(schema.threads.id, id))
        .returning(threadColumns);
      if (!row) throw new Error(`Thread not found: ${id}`);
      if (!row.deletedAt) chatHints.publishChatRow(row.id as ThreadId);
      const primary = await currentDrizzleDb(db)
        .select({ workId: schema.threadWorks.workId })
        .from(schema.threadWorks)
        .where(and(eq(schema.threadWorks.threadId, id), eq(schema.threadWorks.isPrimary, true)))
        .limit(1);
      return mapThread({ ...row, workId: primary[0]?.workId ?? null });
    },
    async setOverrides(id, overrides) {
      const [row] = await currentDrizzleDb(db)
        .update(schema.threads)
        .set({ modelOverride: overrides.model, effortOverride: overrides.effort })
        .where(eq(schema.threads.id, id))
        .returning(threadColumns);
      if (!row) throw new Error(`Thread not found: ${id}`);
      chatHints.publishChatListChanged(row.projectId as ProjectId, {
        threadSetupChanged: row.id as ThreadId,
        audience: { visibility: row.visibility, userId: row.createdByUserId },
      });
      return mapThread(row);
    },
    async setMcpWorkspaceFingerprint(id, fingerprint) {
      await currentDrizzleDb(db)
        .update(schema.threads)
        .set({
          metadata: sql`jsonb_set(${schema.threads.metadata}, '{mcpChangeLog,lastWorkspaceFingerprint}', to_jsonb(${fingerprint}::text), true)`,
        })
        .where(and(eq(schema.threads.id, id), sql`${schema.threads.metadata} ? 'mcpChangeLog'`));
    },
    async setActiveLeaf(id, leafTurnId) {
      const rows = await currentDrizzleDb(db)
        .update(schema.threads)
        .set({ activeLeafTurnId: leafTurnId })
        .where(eq(schema.threads.id, id))
        .returning({ id: schema.threads.id });
      if (rows.length === 0) throw new Error(`Thread not found: ${id}`);
    },
    async bakeInitialPrompt(
      id,
      input: PromptBakeContent,
    ): Promise<{ thread: Thread; bake: PromptBake }> {
      return runInDrizzleTransaction(db, async () => {
        const locked = await lockThreadForMutation(db, id);
        if (!locked) throw new Error(`Thread not found: ${id}`);
        const thread = await this.findById(id);
        if (!thread) throw new Error(`Thread not found: ${id}`);
        if (thread.initialPromptBakeId != null) {
          const bake = await findPromptBakeById(db, thread.initialPromptBakeId);
          if (!bake) throw new Error(`Prompt bake not found: ${thread.initialPromptBakeId}`);
          return { thread, bake };
        }
        const bake = await insertPromptBake(db, { ownerThreadId: id, ...input });
        const [updated] = await currentDrizzleDb(db)
          .update(schema.threads)
          .set({ initialPromptBakeId: bake.id, updatedAt: new Date() })
          .where(and(eq(schema.threads.id, id), isNull(schema.threads.initialPromptBakeId)))
          .returning();
        if (!updated) throw new Error(`Thread initial bake changed while locked: ${id}`);
        const current = await this.findById(id);
        if (!current) throw new Error(`Thread not found: ${id}`);
        return { thread: current, bake };
      });
    },
    async recomputeCostFromModelResponses(id) {
      await writeThreadCostRecompute(db, id);
    },
    async updateCost(id, deltaCostUsd, turnCountIncrement = 0) {
      await writeThreadCostUpdate(db, id, deltaCostUsd, turnCountIncrement);
    },
    async keepWithDeletedWork(id, workId) {
      await currentDrizzleDb(db)
        .update(schema.threads)
        .set({ deletedByWorkId: workId })
        .where(and(eq(schema.threads.id, id), isNotNull(schema.threads.deletedAt)));
    },
    async setTrashState(id, target) {
      const deletedAt = target === "deleted" ? new Date() : null;
      const [row] = await currentDrizzleDb(db)
        .update(schema.threads)
        .set({
          deletedAt,
          deletedByWorkId: target === "visible" ? null : undefined,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.threads.id, id),
            target === "deleted"
              ? isNull(schema.threads.deletedAt)
              : isNotNull(schema.threads.deletedAt),
          ),
        )
        .returning(threadColumns);
      await lineageScratch.reconcile([id]);
      if (!row) throw new Error(`Thread trash transition requires a changed locked row: ${id}`);
      const audience = { visibility: row.visibility, userId: row.createdByUserId };
      if (target === "deleted") {
        chatHints.publishChatListChanged(row.projectId as ProjectId, {
          removedChatIds: [row.id as ThreadId],
          audience,
        });
      } else {
        chatHints.publishChatListChanged(row.projectId as ProjectId, { audience });
      }
      const primary = await currentDrizzleDb(db)
        .select({ workId: schema.threadWorks.workId })
        .from(schema.threadWorks)
        .where(and(eq(schema.threadWorks.threadId, id), eq(schema.threadWorks.isPrimary, true)))
        .limit(1);
      return mapThread({ ...row, workId: primary[0]?.workId ?? null });
    },
  };
}
