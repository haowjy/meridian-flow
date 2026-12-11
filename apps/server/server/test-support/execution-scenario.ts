import { buildInvocationCardContent } from "@meridian/contracts/components";
import type { ReturnResultCapture } from "@meridian/contracts/spawn";
import type { Database } from "@meridian/database";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import * as schema from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import { invocationCardProps } from "../domains/runtime/spawn/spawn-output.js";
import type {
  AdmitExecutionReportInput,
  FinalizeExecutionReportInput,
} from "../domains/threads/ports/repositories.js";
import { createDrizzleRepositoriesForTest } from "./thread-repositories.js";

type ExecutionIds = {
  user: string;
  project: string;
  caller: string;
  callerTurn: string;
  child: string;
  childUserTurn: string;
  execution: string;
  card?: string;
} & ({ root?: never; rootTurn?: never } | { root: string; rootTurn: string });
function executionIds(): ExecutionIds {
  return Object.fromEntries(
    ["user", "project", "caller", "callerTurn", "child", "childUserTurn", "execution"].map(
      (key) => [key, crypto.randomUUID()],
    ),
  ) as ExecutionIds;
}
export async function executionScenario(db: Database, ids = executionIds()) {
  const repos = createDrizzleRepositoriesForTest(db);
  await db.insert(schema.users).values(conformanceUserValues(ids.user, "execution"));
  await db.insert(schema.projects).values({ id: ids.project, userId: ids.user, name: "Reports" });
  if (ids.root) {
    await db.insert(schema.threads).values({
      rootThreadId: ids.root,
      id: ids.root,
      projectId: ids.project,
      createdByUserId: ids.user,
      ref: "c1",
    });
    await db.insert(schema.turns).values({
      id: ids.rootTurn,
      threadId: ids.root,
      position: 1,
      role: "assistant",
      origin: "assistant",
      status: "complete",
    });
    await db
      .update(schema.threads)
      .set({ activeLeafTurnId: ids.rootTurn })
      .where(eq(schema.threads.id, ids.root));
  }
  await db.insert(schema.threads).values({
    rootThreadId: ids.caller,
    id: ids.caller,
    projectId: ids.project,
    createdByUserId: ids.user,
    ref: ids.root ? "p0" : "c1",
    ...(ids.root
      ? {
          kind: "subagent",
          parentThreadId: ids.root,
          rootThreadId: ids.root,
          originTurnId: ids.rootTurn,
          originType: "spawn",
          spawnStatus: "succeeded",
        }
      : {}),
  });
  await db.insert(schema.turns).values({
    id: ids.callerTurn,
    threadId: ids.caller,
    position: 1,
    role: "assistant",
    origin: "assistant",
    status: "complete",
  });
  await db
    .update(schema.threads)
    .set({ activeLeafTurnId: ids.callerTurn })
    .where(eq(schema.threads.id, ids.caller));
  await db.insert(schema.threads).values({
    id: ids.child,
    projectId: ids.project,
    createdByUserId: ids.user,
    ref: "p1",
    kind: "subagent",
    parentThreadId: ids.caller,
    rootThreadId: ids.root ?? ids.caller,
    originTurnId: ids.callerTurn,
    originType: "spawn",
    spawnStatus: "running",
  });
  await db
    .insert(schema.projectHandleCounters)
    .values({ projectId: ids.project, kind: "thread", n: 1 });
  await repos.turns.create({
    id: ids.childUserTurn,
    threadId: ids.child,
    role: "user",
    origin: "system",
    status: "complete",
  });
  await repos.turns.create({
    id: ids.execution,
    threadId: ids.child,
    prevTurnId: ids.childUserTurn,
    role: "assistant",
    origin: "assistant",
    status: "streaming",
  });
  if (ids.card)
    await repos.blocks.create({
      id: ids.card,
      turnId: ids.callerTurn,
      blockType: "custom",
      sequence: 7,
      content: buildInvocationCardContent(
        invocationCardProps({
          agent: "fixture-reviewer",
          agentName: "fixture-reviewer",
          correlation: {
            parentTurnId: ids.callerTurn,
            toolCallId: "spawn-1",
            deliveryMode: "background_notification",
          },
          childThreadId: ids.child,
          execution: null,
          startedAt: "2026-01-01T00:00:00.000Z",
          terminalAt: null,
        }),
      ),
    });
  const input: AdmitExecutionReportInput = {
    childThreadId: ids.child,
    executionTurnId: ids.execution,
    handle: (await repos.threads.findById(ids.child))?.ref ?? "",
    origin: "spawn",
    deliveryMode: "background_notification",
    callerThreadId: ids.caller,
    callerTurnId: ids.callerTurn,
    toolCallId: "spawn-1",
    cardBlockId: ids.card ?? null,
    ...(ids.card ? { agentSlug: "fixture-reviewer" } : {}),
  };
  return {
    ids,
    repos,
    input,
    admit: (changes: Partial<AdmitExecutionReportInput> = {}) =>
      repos.executionReports.admit({ ...input, ...changes }),
    capture: (capture: ReturnResultCapture, toolCallId = "return-1") =>
      repos.executionReports.captureOnce(ids.child, ids.execution, toolCallId, capture),
    finalize: (changes: Partial<FinalizeExecutionReportInput> = {}) =>
      repos.executionReports.finalizeOnce({
        childThreadId: ids.child,
        executionTurnId: ids.execution,
        outcome: "succeeded",
        reason: null,
        source: "return_result",
        summary: "saved",
        ...changes,
      }),
    read: () => repos.executionReports.findByExecution(ids.child, ids.execution),
  };
}
export type ExecutionScenario = Awaited<ReturnType<typeof executionScenario>>;
