import type { ProjectId, ThreadId } from "@meridian/contracts/runtime";
import {
  NEUTRAL_CHAT_STATE,
  type SpawnStatus,
  type ThreadKind,
  type ThreadVisibility,
} from "@meridian/contracts/threads";
import { sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDatabase,
  runAfterDrizzleCommit,
} from "../../../../shared/drizzle-transaction.js";
import type { ProjectWakePort } from "../../../context/index.js";
import type {
  ChatHintAudience,
  ChatHintPublisher,
  ChatStateReader,
} from "../../ports/repositories.js";
import { exactUtcTimestampSql, mapChatWork } from "./visible-conversation-sql.js";

function privateAudience(audience: ChatHintAudience | undefined): string | undefined {
  if (!audience) return undefined;
  if ("privateTo" in audience) return audience.privateTo;
  return audience.visibility === "space" ? undefined : audience.userId;
}

type ChatHintSqlRow = {
  id: string;
  project_id: string;
  title: string | null;
  last_activity_at_exact: string;
  updated_at_exact: string;
  work_id: string | null;
  work_title: string | null;
  kind: ThreadKind;
  parent_thread_id: string | null;
  spawn_status: SpawnStatus | null;
  visibility: ThreadVisibility;
  created_by_user_id: string;
};

export const NOOP_CHAT_HINT_PUBLISHER: ChatHintPublisher = {
  publishChatRow() {},
  publishChatListChanged() {},
};

export function createDrizzleChatHintPublisher(deps: {
  db: DrizzleDatabase;
  chatStates: ChatStateReader;
  wake: ProjectWakePort & { hasSubscribers(): boolean };
  onError?: (threadId: ThreadId, error: unknown) => void;
}): ChatHintPublisher {
  const { db, chatStates, wake, onError } = deps;
  const pendingRows = new Set<ThreadId>();
  let flushScheduled = false;

  async function emitChatRow(threadId: ThreadId): Promise<void> {
    if (!wake.hasSubscribers()) return;
    const conn = currentDrizzleDb(db);
    const [rows, states] = await Promise.all([
      conn.execute(sql`
        SELECT t.id, t.project_id, t.title, t.kind, t.parent_thread_id, t.spawn_status,
          t.visibility, t.created_by_user_id,
          ${exactUtcTimestampSql(sql`t.last_activity_at`)} AS last_activity_at_exact,
          ${exactUtcTimestampSql(sql`t.updated_at`)} AS updated_at_exact,
          primary_work.work_id, primary_work.work_title
        FROM threads t
        JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
        LEFT JOIN LATERAL (
          SELECT tw.work_id, w.name AS work_title
          FROM thread_works tw
          LEFT JOIN works w ON w.id = tw.work_id AND w.deleted_at IS NULL
          WHERE tw.thread_id = CASE
              WHEN t.kind = 'subagent' AND t.parent_thread_id IS NOT NULL THEN t.parent_thread_id
              ELSE t.id
            END
            AND tw.is_primary = true
        ) primary_work ON true
        WHERE t.id = ${threadId}::uuid AND t.deleted_at IS NULL
      `),
      chatStates.readMany([threadId]),
    ]);
    const [row] = Array.from(rows as unknown as Iterable<ChatHintSqlRow>);
    if (!row) return;
    await wake.publish(
      {
        type: "project-chats-hint",
        projectId: row.project_id as ProjectId,
        threadPatch: {
          threadId: row.id,
          title: row.title,
          lastActivityAt: row.last_activity_at_exact,
          updatedAt: row.updated_at_exact,
          chatState: states.get(threadId) ?? NEUTRAL_CHAT_STATE,
          workId: row.work_id,
          work: mapChatWork(row.work_id, row.work_title),
          kind: row.kind,
          parentThreadId: row.parent_thread_id,
          spawnStatus: row.spawn_status,
          visibility: row.visibility,
          userId: row.created_by_user_id,
        },
      },
      privateAudience({ visibility: row.visibility, userId: row.created_by_user_id }),
    );
  }

  return {
    publishChatRow(threadId) {
      if (!wake.hasSubscribers()) return;
      void runAfterDrizzleCommit(() => {
        if (!wake.hasSubscribers()) return;
        pendingRows.add(threadId);
        if (flushScheduled) return;
        flushScheduled = true;
        queueMicrotask(() => {
          flushScheduled = false;
          const ids = [...pendingRows];
          pendingRows.clear();
          for (const id of ids) {
            void emitChatRow(id).catch((error) => onError?.(id, error));
          }
        });
      });
    },
    publishChatListChanged(projectId, options) {
      if (!wake.hasSubscribers()) return;
      const privateTo = privateAudience(options?.audience);
      void runAfterDrizzleCommit(async () => {
        if (!wake.hasSubscribers()) return;
        try {
          await wake.publish(
            {
              type: "project-chats-hint",
              projectId,
              ...(options?.removedChatIds ? { removedChatIds: options.removedChatIds } : {}),
              ...(options?.threadSetupChanged
                ? { threadSetupChanged: options.threadSetupChanged }
                : {}),
            },
            privateTo,
          );
        } catch {
          // Lossy by design.
        }
      });
    },
  };
}
