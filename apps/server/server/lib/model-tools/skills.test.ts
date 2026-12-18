import { numberedView } from "@meridian/agent-edit";
import { toolContentText } from "@meridian/contracts/threads";
import { describe, expect, it } from "vitest";
import { createAllowAllFileAccess } from "../../domains/file-policy/index.js";
import {
  compilePackage,
  createBoundAgentCatalog,
  createInMemoryAgentRevisionStore,
  createPackageLevels,
  noLevelFiles,
} from "../../domains/packages/index.js";
import { createToolExecutor, createToolRegistry } from "../../domains/runtime/index.js";
import { agentFixture } from "../../test-support/agent-fixture.js";
import { createModelToolRegistrations, type ToolWiringDeps } from "./index.js";

const THREAD_ID = "reviewer-thread";

async function reviewerTools() {
  const agentRevisions = createInMemoryAgentRevisionStore({ threadExists: async () => true });
  const catalog = createBoundAgentCatalog({
    offeredModels: [],
    store: agentRevisions,
    levels: createPackageLevels({ store: agentRevisions, levelFiles: noLevelFiles }),
    modelFor: (name) => name ?? "fixture-model",
    modelUnavailable: () => [],
  });
  const { packageRevisionId } = await agentRevisions.installSource(compilePackage(agentFixture()));
  await agentRevisions.settleSave({ userId: "user-1" }, "", async () => ({
    value: undefined,
    publish: { packageRevisionId },
  }));
  const selection = (await catalog.list("user-1", {})).agents.find(
    (agent) => agent.slug === "fixture-reviewer",
  )?.selection;
  if (!selection) throw new Error("Fixture Reviewer not listed");
  const bound = await catalog.resolvePrimary("user-1", selection);
  if (!bound.ok || !bound.revision) throw new Error("Fixture Reviewer definition missing");
  await agentRevisions.bindThread(THREAD_ID, bound.revision.id, bound.configuration, null);
  const deps = {
    documentView: numberedView,
    threads: {
      findById: async (id: string) => ({ id, userId: "user-1", kind: "primary" }),
      findByIdIncludingDeleted: async (id: string) => ({ id, userId: "user-1", kind: "primary" }),
    },
    readAgentChain: async (threadId: string) => [
      {
        threadId,
        permission: "edit",
      },
    ],
    readChainPermission: async () => "edit",
    fileAccess: createAllowAllFileAccess(),
    agentRevisions,
    agentCatalog: catalog,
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
  it("answers a skill outside the chat's set and a path out of the folder as not found", async () => {
    const call = await reviewerTools();
    for (const path of [
      "skills://fixture-missing/SKILL.md",
      "skills://fixture-review/../fixture-missing/SKILL.md",
    ]) {
      expect(await call("read", { path })).toBe(
        `File not found.\nstatus: document_not_found; path: ${path.replace(/\.md$/, "")}`,
      );
    }
    expect(await call("ls", { path: "skills://fixture-missing" })).toBe(
      "skills://fixture-missing/\n  (empty)",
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
      await call("write", { path: "skills://fixture-review/notes.md", content: "x" }),
    ).toContain("Files under skills:// can only be read.");
  });
});
