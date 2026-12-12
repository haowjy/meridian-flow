import type { Database } from "@meridian/database";
import type { CompactionPolicy } from "@meridian-flow/runtime/gateway";
import { processDetachedWork } from "../../../../shared/detached-work.js";
import { executionScenario } from "../../../../test-support/execution-scenario.js";
import { createQuietDrizzleJournalWriter } from "../../../../test-support/journal-writer.js";
import { listLocalConversationTurns } from "../../../../test-support/thread-repositories.js";
import { createDrizzleNoticePort } from "../../../notices/adapters/drizzle-notice-port.js";
import type { NoticePort } from "../../../notices/index.js";
import { createDrizzleRunClaim } from "../../adapters/drizzle-run-claim.js";
import type { WorkContextReader } from "../work-context.js";
import { createTestAgentBinding } from "./runtime-fixtures.js";
import { createRuntimeHarness } from "./runtime-harness.js";
import { scriptedSummarizer } from "./scripted-summarizer.js";
import { createTestDrizzleDelivery } from "./test-drizzle-delivery.js";
import { scriptedGateway } from "./test-gateway.js";
export function createCompactionFixture(db: Database) {
  return async function fixture(
    options: {
      notices?: NoticePort;
      history?: string;
      child?: boolean;
      empty?: boolean;
      summarizer?: ReturnType<typeof scriptedSummarizer>;
      gateway?: ReturnType<typeof scriptedGateway>;
      workContext?: WorkContextReader;
      holdWakes?: boolean;
    } = {},
  ) {
    const { repos, ids } = await executionScenario(db);
    const threadId = options.empty
      ? (
          await repos.threads.create({
            aiWriteMode: "direct",
            id: crypto.randomUUID(),
            userId: ids.user,
            projectId: ids.project,
          })
        ).id
      : options.child
        ? ids.child
        : ids.caller;
    const claim = createDrizzleRunClaim(db, { holderId: "fixture-owner" });
    const eventWriter = createQuietDrizzleJournalWriter(db);
    let threshold: number | undefined = 2500;
    let customPolicy: CompactionPolicy | undefined;
    const compactionPolicyFor = (): CompactionPolicy =>
      customPolicy ?? {
        budgetTokens: threshold !== undefined ? threshold + 150 : 400_000,
        outputReserveCeilingTokens: 65_536,
        wrapUpRoomFraction: 0.5,
      };
    const boundThreadIds = new Set([threadId, ...(options.child ? [ids.caller] : [])]);
    const source = createTestAgentBinding("gpt-5.6-luna", "Write stories.", () => [
      ...boundThreadIds,
    ]);
    const gateway = options.gateway ?? scriptedGateway();
    const summarizer = options.summarizer ?? scriptedSummarizer();
    const { createDrizzleCreditLedger } = await import("../../../billing/index.js");
    const rig = createRuntimeHarness(db, {
      ...(options.holdWakes ? { wakeIfRunnable: async () => {} } : {}),
      backgroundTasks: processDetachedWork,
      creditLedger: createDrizzleCreditLedger(db),
      repos,
      eventWriter,
      runClaim: claim,
      agentRevisions: source,
      summarizer,
      compactionPolicyFor,
      gateway: {
        ...gateway,
        listModels: () => [
          {
            id: "gpt-5.6-luna",
            provider: "openai",
            tokenizer: "o200k" as const,
            displayName: "Fixture",
            contextWindow: 128000,
            maxOutputTokens: 100,
            promptCache: { kind: "automatic", shortTtlSeconds: 60, longTtlSeconds: 60 },
            reasoning: { efforts: ["low", "medium", "high", "max"] },
            wire: "openai" as const,
            inputModalities: ["text" as const, "image" as const],
          },
        ],
      },
      delivery: createTestDrizzleDelivery(db, {
        repos,
        eventWriter,
        runClaim: claim,
        notices: options.notices ?? createDrizzleNoticePort(db),
        ...(options.workContext && { workContext: options.workContext }),
      }),
    });
    await rig.creditLedger.grant({
      userId: ids.user,
      source: "manual",
      amountMillicredits: "1000000000",
      reason: "fixture",
    });
    if (!options.empty) {
      const previous = (await listLocalConversationTurns(repos, threadId)).at(-1);
      const history = await repos.turns.create({
        threadId,
        prevTurnId: previous?.id,
        role: "user",
        origin: "writer",
        status: "complete",
      });
      await repos.blocks.create({
        turnId: history.id,
        blockType: "text",
        sequence: 0,
        content: options.history ?? "old history ".repeat(1500),
        textContent: options.history ?? "old history ".repeat(1500),
        status: "complete",
      });
      const answer = await repos.turns.create({
        threadId,
        prevTurnId: history.id,
        role: "assistant",
        origin: "assistant",
        status: "complete",
      });
      await repos.blocks.create({
        turnId: answer.id,
        blockType: "text",
        sequence: 0,
        content: "old answer",
        textContent: "old answer",
        status: "complete",
      });
    }
    let active = 0;
    rig.deps.onRunStarted = () => {
      active++;
    };
    rig.deps.onRunSettled = () => {
      active--;
    };
    rig.deps.toolExecutor.getDefinitions = () => [];
    return {
      ...rig,
      repos,
      threadId,
      activeRuns: () => active,
      gateway,
      summarizer,
      ids,
      bindThread(id: string) {
        boundThreadIds.add(id);
      },
      setThreshold(value: number | undefined) {
        customPolicy = undefined;
        threshold = value;
      },
      setPolicy(policy: CompactionPolicy | undefined) {
        customPolicy = policy;
      },
    };
  };
}
