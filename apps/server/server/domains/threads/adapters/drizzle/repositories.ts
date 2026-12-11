import type { ThreadId } from "@meridian/contracts/runtime";
import {
  type DrizzleDatabase,
  runInDrizzleTransaction,
  runInRootDrizzleReadSnapshot,
} from "../../../../shared/drizzle-transaction.js";
import type { LineageScratchLifecycle } from "../../../context/index.js";
import type { WorkProjectionMutation } from "../../../projects/index.js";
import { TurnStartConflictError } from "../../domain/turn-start-transition.js";
import type {
  ChatHintPublisher,
  ChatStateReader,
  InternalThreadRepositories,
} from "../../ports/repositories.js";
import { createDrizzleAskRepository } from "./ask-repository.js";
import { createDrizzleBlockRepository } from "./block-repository.js";
import { createDrizzleProjectChatFeedRepository } from "./chat-feed-repository.js";
import { NOOP_CHAT_HINT_PUBLISHER } from "./chat-hint-publisher.js";
import { createDrizzleChatStateReader } from "./chat-state-reader.js";
import { createDrizzleExecutionReportRepository } from "./execution-report-repository.js";
import { createDrizzleThreadMediaInclusionRepository } from "./media-inclusion-repository.js";
import { createDrizzleModelResponseRepository } from "./model-response-repository.js";
import { createDrizzlePromptBakeRepository } from "./prompt-bake-repository.js";
import { createDrizzleThreadDocumentRepository } from "./thread-document-repository.js";
import { createDrizzleThreadRepository } from "./thread-repository.js";
import { createDrizzleThreadUserStateRepository } from "./thread-user-state-repository.js";
import { createDrizzleThreadWorksRepository } from "./thread-works-repository.js";
import { createDrizzleTurnRepository, lockThreadForTurnTransition } from "./turn-repository.js";

export function createDrizzleRepositories(
  db: DrizzleDatabase,
  workActivity: Pick<WorkProjectionMutation, "touchWorks" | "recountAtCommit">,
  lineageScratch: LineageScratchLifecycle,
  threadWorkContextChanged: (threadId: ThreadId) => Promise<void>,
  chatStateReader: ChatStateReader = createDrizzleChatStateReader(db),
  chatHints: ChatHintPublisher = NOOP_CHAT_HINT_PUBLISHER,
): InternalThreadRepositories {
  return {
    asks: createDrizzleAskRepository(db),
    chatStates: chatStateReader,
    threads: createDrizzleThreadRepository(db, { chatStateReader, lineageScratch, chatHints }),
    chatFeed: createDrizzleProjectChatFeedRepository(db, chatStateReader),
    threadUserState: createDrizzleThreadUserStateRepository(db, chatHints),
    threadWorks: createDrizzleThreadWorksRepository(
      db,
      workActivity,
      threadWorkContextChanged,
      chatHints,
    ),
    turns: createDrizzleTurnRepository(db, workActivity),
    promptBakes: createDrizzlePromptBakeRepository(db),
    blocks: createDrizzleBlockRepository(db),
    mediaInclusions: createDrizzleThreadMediaInclusionRepository(db),
    modelResponses: createDrizzleModelResponseRepository(db),
    executionReports: createDrizzleExecutionReportRepository(db),
    readSnapshot(operation) {
      return runInRootDrizzleReadSnapshot(db, operation);
    },
    threadDocuments: createDrizzleThreadDocumentRepository(db),
    transaction(operation, projectWrite) {
      return runInDrizzleTransaction(
        db,
        {
          label: projectWrite?.label ?? "thread.transaction",
          writeKeys: projectWrite && { projects: [projectWrite.projectId] },
        },
        operation,
      );
    },
    runTurnStartTransition(threadId, expectedActiveLeafTurnId, operation) {
      return runInDrizzleTransaction(db, { label: "thread.turn_start" }, async () => {
        const thread = await lockThreadForTurnTransition(db, threadId);
        if (thread.activeLeafTurnId !== expectedActiveLeafTurnId) {
          throw new TurnStartConflictError(threadId, "already_running");
        }
        return operation();
      });
    },
  };
}
