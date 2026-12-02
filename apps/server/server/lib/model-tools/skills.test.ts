import { toolContentText } from "@meridian/contracts/threads";
import { describe, expect, it } from "vitest";
import { createAllowAllFileAccess } from "../../domains/file-policy/index.js";
import {
  createBoundAgentCatalog,
  createInMemoryAgentRevisionStore,
  noLevelFiles,
} from "../../domains/packages/index.js";
import { createToolExecutor, createToolRegistry } from "../../domains/runtime/index.js";
import { agentFixture } from "../../test-support/agent-fixture.js";
import { createModelToolRegistrations, type ToolWiringDeps } from "./index.js";

const THREAD_ID = "reviewer-thread";

async function reviewerTools({ bindSkills = true } = {}) {
  const agentRevisions = createInMemoryAgentRevisionStore({ threadExists: async () => true });
  const catalog = createBoundAgentCatalog({
    offeredModels: [],
    store: agentRevisions,
    levelFiles: noLevelFiles,
    builtins: [agentFixture()],
    modelFor: (name) => name ?? "fixture-model",
    modelUnavailable: () => [],
  });
  const selection = (await catalog.list("user-1", {})).agents.find(
    (agent) => agent.slug === "fixture-reviewer",
  )?.selection;
  if (!selection) throw new Error("Fixture Reviewer not listed");
  const bound = await catalog.resolvePrimary("user-1", selection);
  if (!bound.ok) throw new Error("Fixture Reviewer definition missing");
  const configuration = bindSkills
    ? bound.configuration
    : { ...bound.configuration, skills: { load: [], available: [] } };
  await agentRevisions.bindThread(THREAD_ID, bound.revision.id, configuration, null);
  const deps = {
    threads: { findById: async (id: string) => ({ id, userId: "user-1" }) },
    readAgentChain: async (threadId: string) => [
      {
        threadId,
        permission: "edit",
      },
    ],
    readChainPermission: async () => "edit",
    fileAccess: createAllowAllFileAccess(),
    agentRevisions,
  } as unknown as ToolWiringDeps;
  const executor = createToolExecutor(
    createToolRegistry({ registrations: createModelToolRegistrations(deps) }),
    {
      async resolveCommand() {
        throw new Error("a refused write opens no command");
      },
    },
  );
  return async (name: string, input: Record<string, unknown>) =>
    toolContentText(
      (
        await executor.executeTool({ id: "call-1", name, arguments: input }, {
          threadId: THREAD_ID,
          turnId: "turn-1",
          responseIdentity: { modelResponseId: "response-1" },
          commandOwner: { accountId: "user-1", projectId: "project-1" },
        } as never)
      ).content,
    );
}

describe("skills:// at the model tools", () => {
  it("answers an unbound skill and a path out of the folder as not found", async () => {
    const unbound = await reviewerTools({ bindSkills: false });
    expect(await unbound("read", { path: "skills://fixture-review/SKILL.md" })).toBe(
      "status: document_not_found; path: skills://fixture-review/SKILL\n\nFile not found.",
    );
    expect(await unbound("ls", { path: "skills://fixture-review" })).toBe(
      "skills://fixture-review/\n  (empty)",
    );
    const bound = await reviewerTools();
    expect(
      await bound("read", { path: "skills://fixture-review/../fixture-review/SKILL.md" }),
    ).toBe(
      "status: document_not_found; path: skills://fixture-review/../fixture-review/SKILL\n\nFile not found.",
    );
  });

  it("loads a source SKILL.md at its extensionless model name", async () => {
    const call = await reviewerTools();
    const body = await call("skill", { name: "fixture-review" });
    expect(body).toContain("skills://fixture-review/SKILL\n");
    expect(body).not.toContain(".md");
    expect(await call("read", { path: "skills://fixture-review/SKILL.md" })).toBe(body);
    expect(await call("read", { path: "skills://fixture-review/SKILL" })).toBe(body);
    expect(await call("ls", { path: "skills://fixture-review" })).not.toContain(".md");
    expect(
      await call("read", { path: "skills://fixture-review/SKILL", format: "outline" }),
    ).toContain("format: outline");
  });

  it("refuses writes to skills://", async () => {
    const call = await reviewerTools();
    expect(
      await call("write", {
        command: "create",
        path: "skills://fixture-review/notes.md",
        content: "x",
      }),
    ).toContain("Files under skills:// can only be read.");
  });
});
