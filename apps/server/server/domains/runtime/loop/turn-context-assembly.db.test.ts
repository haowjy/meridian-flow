import { hashlineView } from "@meridian/agent-edit";
import { describe, expect, it } from "vitest";
import { compactionPolicyFor } from "../../../lib/gateway/model-catalog.js";
import { useRollbackTestDatabase } from "../../../test-support/drizzle-reset.js";
import { seedThreadProject } from "../../../test-support/thread-fixtures.js";
import { createDrizzleRepositoriesForTest } from "../../../test-support/thread-repositories.js";
import { testWorkHandle } from "../../../test-support/work-handle.js";
import { createDrizzleAgentRevisionStore } from "../../packages/index.js";
import { createToolRegistry } from "../tools/index.js";
import { assembleNextTurnContext } from "./turn-context-assembly.js";
import type { WorkContextReader } from "./work-context.js";

const database = useRollbackTestDatabase();

function emptyWorkContext(projectId: string): WorkContextReader {
  return {
    async renderForThread() {
      return {
        text: "",
        current: {
          projectId,
          execution: {
            scope: {
              workId: "00000000-0000-0000-0000-000000000002",
              workHandle: testWorkHandle("w1"),
            },
            aiWriteMode: "direct",
            draftId: "workdraft001",
          },
        },
      };
    },
  };
}

describe("assembleNextTurnContext invoked skill tool", () => {
  it("offers skill on the turn after a later /skill in a chat baked without skills", async () => {
    const project = await seedThreadProject(database.current);
    const repos = createDrizzleRepositoriesForTest(database.current);
    const agentRevisions = createDrizzleAgentRevisionStore(database.current);
    const thread = await repos.threads.create({
      aiWriteMode: "direct",
      userId: project.userId,
      projectId: project.id,
    });
    await agentRevisions.bindThread(
      thread.id,
      null,
      {
        model: "fixture-model",
        skills: { load: [], available: [] },
        namedTargets: [],
        agents: {},
        permission: "edit",
      },
      null,
    );
    const baseTools = ["read", "skill"].map((name) => ({
      type: "function" as const,
      name,
      description: name,
      inputSchema: {},
    }));
    const assemble = async () => {
      const current = await repos.threads.findById(thread.id);
      if (!current) throw new Error("Thread missing");
      return assembleNextTurnContext({
        documentView: hashlineView,
        promptHintsFor: () => [],
        compactionPolicyFor,
        thread: current,
        turns: [],
        blocks: [],
        agentRevisions,
        agentCatalog: { followRemovedModel: async (_userId, _projectId, _thread, bound) => bound },
        gateway: { listModels: () => [], getDefaultModel: () => "test-model" },
        threads: repos.threads,
        toolRegistry: createToolRegistry(),
        baseTools,
        promptBakes: repos.promptBakes,
        persistBake: true,
        bakeInitialPrompt: repos.threads.bakeInitialPrompt.bind(repos.threads),
        workContext: emptyWorkContext(project.id),
      });
    };
    const names = (tools: { name: string }[]) => tools.map((tool) => tool.name);

    const first = await assemble();
    expect(names(first.tools)).toEqual(["read"]);

    await agentRevisions.recordInvokedSkill(thread.id, {
      name: "story-review",
      packageRevisionId: "package-revision-1",
      path: "skills/story-review/SKILL.md",
      contentDigest: "digest",
    });
    const afterInvoke = await assemble();
    expect(names(afterInvoke.tools)).toEqual(["read", "skill"]);
    expect(afterInvoke.generateRequest.tools).toEqual(afterInvoke.tools);
    expect(afterInvoke.systemPrompt).toBe(first.systemPrompt);
  });
});

describe("assembleNextTurnContext agentless overlay freeze", () => {
  it("keeps a spawn-time overlay in a later frozen turn", async () => {
    const project = await seedThreadProject(database.current);
    const repos = createDrizzleRepositoriesForTest(database.current);
    const agentRevisions = createDrizzleAgentRevisionStore(database.current);
    const parent = await repos.threads.create({
      aiWriteMode: "direct",
      userId: project.userId,
      projectId: project.id,
    });
    const parentTurn = await repos.turns.create({
      threadId: parent.id,
      role: "assistant",
      origin: "assistant",
      status: "complete",
    });
    const child = await repos.threads.createSubagent({
      aiWriteMode: "direct",
      userId: project.userId,
      projectId: project.id,
      parentThreadId: parent.id,
      rootThreadId: parent.id,
      originTurnId: parentTurn.id,
      spawnDepth: 1,
      title: "Child",
    });
    await agentRevisions.bindThread(
      parent.id,
      null,
      {
        model: "fixture-model",
        skills: { load: [], available: [] },
        namedTargets: [],
        agents: {},
        permission: "edit",
      },
      null,
    );
    await agentRevisions.bindThread(
      child.id,
      null,
      {
        model: "fixture-model",
        skills: { load: [], available: [] },
        namedTargets: [],
        agents: {},
        permission: "edit",
      },
      { appendSystemPrompt: "Overridden child prompt." },
    );

    const assemble = async (threadId: string) => {
      const current = await repos.threads.findById(threadId);
      if (!current) throw new Error("Thread missing");
      return assembleNextTurnContext({
        documentView: hashlineView,
        promptHintsFor: () => [],
        compactionPolicyFor,
        thread: current,
        turns: [],
        blocks: [],
        agentRevisions,
        agentCatalog: { followRemovedModel: async (_userId, _projectId, _thread, bound) => bound },
        gateway: { listModels: () => [], getDefaultModel: () => "test-model" },
        threads: repos.threads,
        toolRegistry: createToolRegistry(),
        promptBakes: repos.promptBakes,
        persistBake: true,
        bakeInitialPrompt: repos.threads.bakeInitialPrompt.bind(repos.threads),
        workContext: emptyWorkContext(project.id),
      });
    };

    const first = await assemble(child.id);
    expect(first.systemPrompt).toContain("Overridden child prompt.");
    expect(first.systemPrompt).toContain("You are a subagent.");

    const second = await assemble(child.id);
    expect(second.systemPrompt).toBe(first.systemPrompt);
    expect(second.systemPrompt).toContain("Overridden child prompt.");
  });
});
