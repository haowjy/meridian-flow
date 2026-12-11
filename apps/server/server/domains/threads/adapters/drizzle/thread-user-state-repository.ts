import type { ProjectId } from "@meridian/contracts/runtime";
import * as schema from "@meridian/database/schema";
import { sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../../shared/drizzle-transaction.js";
import type { ChatHintPublisher, ThreadUserStateRepository } from "../../ports/repositories.js";
import { NOOP_CHAT_HINT_PUBLISHER } from "./chat-hint-publisher.js";

export function createDrizzleThreadUserStateRepository(
  db: DrizzleDatabase,
  chatHints: ChatHintPublisher = NOOP_CHAT_HINT_PUBLISHER,
): ThreadUserStateRepository {
  return {
    async update(input) {
      const [row] = await currentDrizzleDb(db)
        .insert(schema.threadUserState)
        .values(input)
        .onConflictDoUpdate({
          target: [schema.threadUserState.threadId, schema.threadUserState.userId],
          set: { isFavorite: input.isFavorite },
        })
        .returning({
          threadId: schema.threadUserState.threadId,
          isFavorite: schema.threadUserState.isFavorite,
          projectId: sql<ProjectId>`(SELECT project_id FROM threads WHERE id = ${schema.threadUserState.threadId})`,
        });
      if (!row) throw new Error(`Failed to update thread user state: ${input.threadId}`);
      if (row.projectId) {
        chatHints.publishChatListChanged(row.projectId, { audience: { privateTo: input.userId } });
      }
      return { threadId: row.threadId, isFavorite: row.isFavorite };
    },
  };
}
