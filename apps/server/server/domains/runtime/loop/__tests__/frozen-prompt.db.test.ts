import { createHash } from "node:crypto";
import { NO_OVERRIDES, type ThreadSwapPreviewRequest } from "@meridian/contracts/threads";
import { threads, turns } from "@meridian/database/schema";
import type {
  ContentPart,
  Gateway,
  Message,
  ModelInfo,
  Tool,
} from "@meridian-flow/runtime/gateway";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { useCommittedThreadDatabase } from "../../../../test-support/drizzle-reset.js";
import { createInMemoryLevelFiles } from "../../../../test-support/in-memory-level-files.js";
import { seedThreadProject } from "../../../../test-support/thread-fixtures.js";
import {
  createDrizzleRepositoriesForTest,
  findThreadMediaInclusions,
  listLocalConversationTurns,
} from "../../../../test-support/thread-repositories.js";
import { BILLING_MARGIN } from "../../../billing/index.js";
import {
  compilePackage,
  createBoundAgentCatalog,
  createDrizzleAgentRevisionStore,
} from "../../../packages/index.js";
import { createProjectWorkRepositoriesForTest } from "../../../projects/test-support/project-repository.js";
import {
  decodeMediaInclusionMetadata,
  forkThreadAgent,
  type HandoffBriefLauncher,
  handoffThreadAgent,
  isPromptEpochMetadata,
  rebindThreadWork,
  SubagentDerivationError,
  type ThreadAgentSwapDeps,
} from "../../../threads/index.js";
import { turnGraph } from "../../../threads/ports/turn-graph.js";
import { createLayeredTokenRateSource } from "../../costing/pricing.js";
import type { MediaResolverPort } from "../../ports/media-resolver.js";
import { createReportPublisher } from "../../spawn/report-publisher.js";
import { previewThreadSwap } from "../preview-thread-swap.js";
import { createWorkContextReader } from "../work-context.js";
import { bytesMedia } from "./media-test-support.js";
import { createRuntimeHarness, runtimeScenario } from "./runtime-harness.js";
import { scriptedGateway } from "./test-gateway.js";

const db = useCommittedThreadDatabase();

function systemHash(messages: Message[]) {
  const system = messages.filter((message) => message.role === "system");
  expect(system).toHaveLength(1);
  const text = system[0].content.map((part) => (part.type === "text" ? part.text : "")).join("");
  return createHash("sha256").update(text).digest("hex");
}

async function fixture(
  onStream?: (call: number) => Promise<void>,
  threadId?: string,
  gatewayOverride?: ReturnType<typeof scriptedGateway> & Pick<Gateway, "listModels">,
  mediaResolver?: MediaResolverPort,
) {
  const project = await seedThreadProject(db);
  const { userId } = project;
  const { projects, works } = createProjectWorkRepositoriesForTest(db);
  const repos = createDrizzleRepositoriesForTest(db);
  const agentRevisions = createDrizzleAgentRevisionStore(db);
  const levels = createInMemoryLevelFiles();
  const agentCatalog = createBoundAgentCatalog({
    offeredModels: [],
    store: agentRevisions,
    levelFiles: levels,
    builtins: [],
    modelFor: (name) => name ?? "gpt-5.6-luna",
    modelUnavailable: () => [],
  });
  levels.write(
    "user",
    "agents/writer.md",
    "---\nname: Writer\nmode: primary\n---\n\nOriginal writer.",
  );
  await agentCatalog.savePackages(userId, { packages: [{ level: "user", folder: "" }] });
  const original = (await agentCatalog.list(userId, {})).agents.find(
    (agent) => agent.slug === "writer",
  ) as { selection: { slug: string; definitionRevisionId: string } };
  const noWork = await works.ensureNoWork(project.id);
  const thread = await repos.threads.create({
    aiWriteMode: "direct",
    id: threadId,
    userId,
    projectId: project.id,
  });
  await repos.threadWorks.addMembership(thread.id, noWork.id, true, project.id);
  const binding = await agentCatalog.resolvePrimary(thread.userId, original.selection);
  if (!binding.ok) throw new Error("Fixture binding unavailable");
  await agentRevisions.bindThread(thread.id, binding.revision.id, binding.configuration, null);
  const gateway =
    gatewayOverride ??
    scriptedGateway({ onStream, usage: { inputTokens: 1000, outputTokens: 100 } });
  const workContext = createWorkContextReader({
    ...repos,
    works,
    topPrimaryChats: {
      resolveTopPrimaryChat: async (id) => {
        let current = await repos.threads.findById(id);
        while (current && current.kind !== "primary" && current.parentThreadId) {
          current = await repos.threads.findById(current.parentThreadId);
        }
        return current?.kind === "primary" && current.ref
          ? { chatId: current.id, chatRef: current.ref }
          : null;
      },
    },
    readChainPermission: async () => "edit" as const,
  });
  const rig = createRuntimeHarness(db, {
    repos,
    agentRevisions,
    gateway,
    workContext,
    agentCatalog,
    ...(mediaResolver ? { mediaResolver } : {}),
  });
  await rig.creditLedger.grant({
    userId: thread.userId,
    source: "manual",
    amountMillicredits: "10000000",
    reason: "fixture",
  });
  const derive: ThreadAgentSwapDeps & {
    handoffBriefs: HandoffBriefLauncher;
  } = {
    ...repos,
    projects,
    works,
    agentRevisions,
    agentCatalog,
    eventWriter: rig.deps.eventWriter,
    workContextNotices: rig.delivery,
    effectiveWriteMode: (id) => rig.delivery.effectiveWriteMode(id),
    handoffBriefs: {
      async hold() {
        return {
          async release() {},
          onLost() {
            return () => undefined;
          },
        };
      },
      launchAfterCommit() {},
    },
  };
  async function run(threadId = thread.id, tools?: Tool[]) {
    const run = await rig.orchestrator.prepare({ threadId, userText: "Continue.", tools });
    const outcome = await run.execute();
    expect(outcome.status, JSON.stringify(outcome)).toBe("complete");
    return run;
  }
  return {
    ...rig,
    levels,
    repos,
    thread,
    works,
    original,
    derive,
    run,
    requests: gateway.requests,
  };
}

describe("frozen prompt provider requests", () => {
  it("pins complete requests for a plain thread, fork, and fork cut at an inherited turn", async () => {
    let nextId = 1;
    vi.spyOn(globalThis.crypto, "randomUUID").mockImplementation(
      () =>
        `00000000-0000-4000-8000-${String(nextId++).padStart(12, "0")}` as ReturnType<
          Crypto["randomUUID"]
        >,
    );
    const model: ModelInfo = {
      id: "gpt-5.6-luna",
      provider: "openai",
      tokenizer: "o200k" as const,
      displayName: "Fixture",
      contextWindow: 100_000,
      maxOutputTokens: 4_096,
      promptCache: { kind: "explicit", shortTtlSeconds: 60 * 60, longTtlSeconds: 60 * 60 },
      reasoning: { efforts: ["low", "medium", "high", "max"] },
      wire: "openai",
      inputModalities: ["text"],
    };
    const tools: Tool[] = [
      {
        type: "function",
        name: "grep",
        description: "Search the story notes.",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
          additionalProperties: false,
        },
      },
    ];
    const gateway = Object.assign(
      scriptedGateway({ usage: { inputTokens: 1000, outputTokens: 100 } }),
      { listModels: () => [model] },
    );
    try {
      const rig = await fixture(undefined, "00000000-0000-4000-8000-000000000010", gateway);
      const plain = await rig.run(rig.thread.id, tools);
      const { thread: fork } = await forkThreadAgent(rig.derive, {
        id: "00000000-0000-4000-8000-000000000020",
        threadId: rig.thread.id,
        userId: rig.thread.userId,
        originTurnId: plain.executionTurnId,
      });
      await rig.run(fork.id, tools);
      const { thread: nestedFork } = await forkThreadAgent(rig.derive, {
        id: "00000000-0000-4000-8000-000000000030",
        threadId: fork.id,
        userId: fork.userId,
        originTurnId: plain.executionTurnId,
      });
      await rig.run(nestedFork.id, tools);

      expect(gateway.requests).toHaveLength(3);
      expect(gateway.requests[0]?.promptCacheKey).toBe(rig.thread.id);
      expect(gateway.requests[1]?.promptCacheKey).toBe(rig.thread.id);
      expect(gateway.requests[2]?.promptCacheKey).toBe(rig.thread.id);
      expect(gateway.requests[0]?.tools).toEqual(tools);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("forks the latest image decision at the cutoff after the source loses its asset", async () => {
    const gateway = Object.assign(
      scriptedGateway({ usage: { inputTokens: 1000, outputTokens: 100 } }),
      {
        listModels: () => [
          {
            id: "gpt-5.6-luna",
            provider: "openai" as const,
            tokenizer: "o200k" as const,
            displayName: "Fixture",
            contextWindow: 100_000,
            maxOutputTokens: 4_096,
            promptCache: {
              kind: "automatic" as const,
              shortTtlSeconds: null,
              longTtlSeconds: null,
            },
            wire: "openai" as const,
            inputModalities: ["text" as const, "image" as const],
          },
        ],
      },
    );
    let assetAvailable = true;
    const rig = await fixture(undefined, undefined, gateway, {
      async resolve() {
        return assetAvailable ? bytesMedia({ data: "aW1hZ2U=", sizeBytes: 5 }) : null;
      },
    });
    const image = {
      type: "image" as const,
      documentId: "44444444-4444-4444-8444-000000000101",
      uri: ".meridian/chats/c1/uploads/asset-lost-before-fork.png",
    };

    await rig.send(rig.thread.id, "remember this image", {
      blocks: [{ type: "text", text: "remember this image" }, image],
    });
    const original = await rig.orchestrator.prepare({ threadId: rig.thread.id, drain: true });
    await original.execute();
    const originalImage = (await rig.repos.blocks.listByThread(rig.thread.id)).find(
      (block) => block.blockType === "media",
    );
    if (!originalImage) throw new Error("Missing original image block");
    expect(
      (await findThreadMediaInclusions(rig.repos, rig.thread.id)).find(
        (decision) => decision.blockId === originalImage.id,
      )?.included,
    ).toBe(true);

    assetAvailable = false;
    await rig.run(rig.thread.id);
    expect(
      (await findThreadMediaInclusions(rig.repos, rig.thread.id)).find(
        (decision) => decision.blockId === originalImage.id,
      )?.included,
    ).toBe(false);
    expect(
      (await listLocalConversationTurns(rig.repos, rig.thread.id)).filter(
        (turn) => decodeMediaInclusionMetadata(turn.metadata) !== null,
      ),
    ).toHaveLength(1);

    const { thread: fork } = await forkThreadAgent(rig.derive, {
      id: crypto.randomUUID(),
      threadId: rig.thread.id,
      userId: rig.thread.userId,
      originTurnId: original.executionTurnId,
    });
    expect(
      (await findThreadMediaInclusions(rig.repos, fork.id)).find(
        (decision) => decision.blockId === originalImage.id,
      ),
    ).toMatchObject({ included: true });
  });

  it("isolates image inclusion and eviction decisions between fork and source", async () => {
    const model: ModelInfo = {
      id: "gpt-5.6-luna",
      provider: "openai",
      tokenizer: "o200k" as const,
      displayName: "Fixture",
      contextWindow: 100_000,
      maxOutputTokens: 4_096,
      promptCache: { kind: "automatic", shortTtlSeconds: null, longTtlSeconds: null },
      reasoning: { efforts: ["low", "medium", "high", "max"] },
      wire: "openai",
      inputModalities: ["text", "image"],
      mediaLimits: { maxImages: 2 },
    };
    const gateway = Object.assign(
      scriptedGateway({ usage: { inputTokens: 1000, outputTokens: 100 } }),
      { listModels: () => [model] },
    );
    const rig = await fixture(undefined, undefined, gateway, {
      async resolve(_context, { ref: reference }) {
        if (!("documentId" in reference)) return null;
        return bytesMedia({ data: reference.uri, sizeBytes: 5 });
      },
    });
    let imageId = 1;
    function image(uri: string) {
      return {
        type: "image" as const,
        documentId: `44444444-4444-4444-8444-${String(imageId++).padStart(12, "0")}`,
        uri,
      };
    }
    async function sendAndRun(threadId: string, text: string, images: ReturnType<typeof image>[]) {
      await rig.send(threadId, text, {
        blocks: [{ type: "text", text }, ...images],
      });
      const run = await rig.orchestrator.prepare({ threadId, drain: true });
      await run.execute();
      return run;
    }
    const originalImage = image(".meridian/chats/c1/uploads/original.png");
    const original = await sendAndRun(rig.thread.id, "original", [originalImage]);
    const originalImageBlock = (await rig.repos.blocks.listByThread(rig.thread.id)).find(
      (block) => block.blockType === "media",
    );
    expect(originalImageBlock).toBeDefined();
    expect(
      (await findThreadMediaInclusions(rig.repos, rig.thread.id)).find(
        (decision) => decision.blockId === originalImageBlock?.id,
      )?.included,
    ).toBe(true);
    const { thread: firstFork } = await forkThreadAgent(rig.derive, {
      id: crypto.randomUUID(),
      threadId: rig.thread.id,
      userId: rig.thread.userId,
      originTurnId: original.executionTurnId,
    });
    const { thread: secondFork } = await forkThreadAgent(rig.derive, {
      id: crypto.randomUUID(),
      threadId: rig.thread.id,
      userId: rig.thread.userId,
      originTurnId: original.executionTurnId,
    });

    await sendAndRun(rig.thread.id, "source eviction", [
      image(".meridian/chats/c1/uploads/source-large-1.png"),
      image(".meridian/chats/c1/uploads/source-large-2.png"),
    ]);
    const sourceImages = (await rig.repos.blocks.listByThread(rig.thread.id)).filter(
      (block) => block.blockType === "media",
    );
    const sourceDecisions = await findThreadMediaInclusions(rig.repos, rig.thread.id);
    expect(
      sourceDecisions.find((decision) => decision.blockId === sourceImages[0]?.id)?.included,
    ).toBe(false);
    expect(
      (await listLocalConversationTurns(rig.repos, rig.thread.id)).filter(
        (turn) => decodeMediaInclusionMetadata(turn.metadata) !== null,
      ),
    ).toHaveLength(1);

    const forkAfterSourceEviction = await forkThreadAgent(rig.derive, {
      id: crypto.randomUUID(),
      threadId: rig.thread.id,
      userId: rig.thread.userId,
      originTurnId: original.executionTurnId,
    });
    await sendAndRun(forkAfterSourceEviction.thread.id, "cutoff still includes image", []);
    expect(
      (await findThreadMediaInclusions(rig.repos, forkAfterSourceEviction.thread.id)).find(
        (decision) => decision.blockId === originalImageBlock?.id,
      ),
    ).toMatchObject({ included: true, decisionTurnId: expect.any(String) });
    expect(
      gateway.requests
        .at(-1)
        ?.messages.flatMap((message): readonly ContentPart[] => message.content)
        .some((part) => part.type === "media"),
    ).toBe(true);

    await sendAndRun(firstFork.id, "first fork retains source image", []);
    expect(
      (await findThreadMediaInclusions(rig.repos, firstFork.id)).find(
        (decision) => decision.blockId === originalImageBlock?.id,
      )?.included,
    ).toBe(true);
    const firstForkRequest = gateway.requests.at(-1);
    expect(
      firstForkRequest?.messages
        .flatMap((message): readonly ContentPart[] => message.content)
        .some((part) => part.type === "media"),
    ).toBe(true);
    expect(
      firstForkRequest?.messages
        .flatMap((message): readonly ContentPart[] => message.content)
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n"),
    ).not.toContain("Image context changed.");

    await sendAndRun(firstFork.id, "first fork eviction", [
      image(".meridian/chats/c1/uploads/fork-large-1.png"),
      image(".meridian/chats/c1/uploads/fork-large-2.png"),
    ]);
    const firstForkDecisions = await findThreadMediaInclusions(rig.repos, firstFork.id);
    expect(
      firstForkDecisions.find((decision) => decision.blockId === originalImageBlock?.id)?.included,
    ).toBe(false);
    expect(
      (await listLocalConversationTurns(rig.repos, firstFork.id)).filter(
        (turn) => decodeMediaInclusionMetadata(turn.metadata) !== null,
      ),
    ).toHaveLength(1);

    expect(
      (await findThreadMediaInclusions(rig.repos, secondFork.id)).find(
        (decision) => decision.blockId === originalImageBlock?.id,
      )?.included,
    ).toBe(true);
    expect(
      (await listLocalConversationTurns(rig.repos, secondFork.id)).filter(
        (turn) => decodeMediaInclusionMetadata(turn.metadata) !== null,
      ),
    ).toHaveLength(0);
    expect(
      (await findThreadMediaInclusions(rig.repos, rig.thread.id)).find(
        (decision) => decision.blockId === sourceImages[0]?.id,
      )?.included,
    ).toBe(false);

    const reverseImage = image(".meridian/chats/c1/uploads/reverse-source.png");
    const reverseSourceRun = await sendAndRun(rig.thread.id, "fresh source image", [reverseImage]);
    const reverseImageBlock = (await rig.repos.blocks.listByThread(rig.thread.id)).find((block) => {
      const content = block.content as { ref?: { uri?: string } } | null;
      return block.blockType === "media" && content?.ref?.uri === reverseImage.uri;
    });
    if (!reverseImageBlock) throw new Error("Missing reverse-direction source image block");
    const reverseFork = await forkThreadAgent(rig.derive, {
      id: crypto.randomUUID(),
      threadId: rig.thread.id,
      userId: rig.thread.userId,
      originTurnId: reverseSourceRun.executionTurnId,
    });
    await sendAndRun(reverseFork.thread.id, "fork evicts image", [
      image(".meridian/chats/c1/uploads/reverse-fork-large-1.png"),
      image(".meridian/chats/c1/uploads/reverse-fork-large-2.png"),
    ]);
    expect(
      (await findThreadMediaInclusions(rig.repos, reverseFork.thread.id)).find(
        (decision) => decision.blockId === reverseImageBlock.id,
      )?.included,
    ).toBe(false);
    expect(
      (await findThreadMediaInclusions(rig.repos, rig.thread.id)).find(
        (decision) => decision.blockId === reverseImageBlock.id,
      )?.included,
    ).toBe(true);
  });

  it("keeps one hash through steer, child notice, request-only notice, skill and Work switch across runs", async () => {
    const rig = await fixture(async (call) => {
      if (call === 1) {
        await rig.send(rig.thread.id, "Tighten the dialogue.", { activatedSkillSlugs: ["craft"] });
        await rig.delivery.enqueue({
          threadId: rig.thread.id,
          intent: "notice",
          provenance: { kind: "system", source: "probe" },
          body: { kind: "text", text: "Request-only reminder." },
          idempotencyKey: "reminder",
        });
      }
    });
    rig.levels.write(
      "user",
      "skills/craft/SKILL.md",
      "---\nname: Craft\ndescription: Dialogue craft\n---\n\nUse distinctive dialogue.",
    );
    await rig.derive.agentCatalog.savePackages(rig.thread.userId, {
      packages: [{ level: "user", folder: "" }],
    });
    const first = await rig.run();
    expect(rig.requests).toHaveLength(2);
    const child = await rig.repos.threads.createSubagent({
      aiWriteMode: "direct",
      userId: rig.thread.userId,
      projectId: rig.thread.projectId,
      parentThreadId: rig.thread.id,
      rootThreadId: rig.thread.id,
      originTurnId: first.executionTurnId,
      spawnDepth: 1,
    });
    const execution = await rig.repos.turns.create({
      threadId: child.id,
      role: "assistant",
      origin: "assistant",
      status: "complete",
    });
    await rig.repos.executionReports.admit({
      childThreadId: child.id,
      executionTurnId: execution.id,
      handle: child.ref ?? "",
      origin: "spawn",
      deliveryMode: "background_notification",
      callerThreadId: rig.thread.id,
      callerTurnId: first.executionTurnId,
      toolCallId: "spawn-1",
      cardBlockId: null,
    });
    await rig.repos.executionReports.finalizeOnce({
      childThreadId: child.id,
      executionTurnId: execution.id,
      outcome: "succeeded",
      reason: null,
      source: "return_result",
      summary: "Private report body",
    });
    await createReportPublisher({
      repos: rig.repos,
      eventWriter: rig.deps.eventWriter,
      eventSink: rig.deps.eventSink,
      delivery: rig.delivery,
    }).publish(child.id, execution.id);
    const work = await rig.works.create({ projectId: rig.thread.projectId, name: "Revision" });
    await rebindThreadWork(
      {
        ...rig.repos,
        works: rig.works,
        workContextNotices: rig.delivery,
      },
      { threadId: rig.thread.id, workId: work.id },
    );
    await rig.run();
    await rig.run();
    expect(rig.requests).toHaveLength(4);
    const rendered = rig.requests.map((request) => JSON.stringify(request.messages));
    expect(rendered[1]).toContain("Request-only reminder.");
    expect(rendered[1]).toContain("Use distinctive dialogue.");
    expect(rendered[2]).toContain(`Subagent ${child.ref} finished`);
    expect(rendered[2]).toContain("Revision");
    expect(rendered[2]).not.toContain("Private report body");
    expect(new Set(rig.requests.map((request) => systemHash(request.messages))).size).toBe(1);
  });

  it("keeps the source Agent and frozen prompt on forks and same-Agent handoff", async () => {
    const rig = await fixture();
    await rig.run();
    const parent = await rig.repos.threads.findById(rig.thread.id);
    const work = await rig.works.create({ projectId: rig.thread.projectId, name: "Later Work" });
    await rig.repos.threadWorks.rebindPrimary(rig.thread.id, work.id, work.projectId);
    rig.levels.write(
      "user",
      "agents/writer.md",
      "---\nname: Writer\nmode: primary\n---\n\nAdvanced writer.",
    );
    await rig.derive.agentCatalog.savePackages(rig.thread.userId, {
      packages: [{ level: "user", folder: "" }],
    });
    const sourceCutoff =
      (await turnGraph(rig.repos.turns).listByThread(rig.thread.id)).at(-1) ?? null;
    if (!sourceCutoff) throw new Error("Expected source cutoff turn");
    for (let index = 0; index < 2; index += 1) {
      const { thread: fork } = await forkThreadAgent(rig.derive, {
        id: crypto.randomUUID(),
        threadId: rig.thread.id,
        userId: rig.thread.userId,
        originTurnId: sourceCutoff.id,
      });
      expect(fork.initialPromptBakeId).toBe(parent?.initialPromptBakeId);
      expect(fork.agentDefinitionRevisionId).toBe(rig.original.selection.definitionRevisionId);
      expect(fork.agentName).toBe("Writer");
      await rig.run(fork.id);
      const request = rig.requests[rig.requests.length - 1];
      expect(
        request.messages.some(
          (message) =>
            message.role === "user" &&
            message.content.some(
              (part) => part.type === "text" && part.text.includes('current: w1 "Later Work"'),
            ),
        ),
      ).toBe(true);
      expect(systemHash(request.messages)).toBe(systemHash(rig.requests[0].messages));
      expect(
        request.messages.some(
          (message) =>
            message.role === "user" &&
            JSON.stringify(message.content).includes("<system_update>") &&
            JSON.stringify(message.content).includes("Forked conversation"),
        ),
      ).toBe(true);
    }
    const { thread: handoff } = await handoffThreadAgent(rig.derive, {
      overrides: NO_OVERRIDES,
      id: crypto.randomUUID(),
      originTurnId: sourceCutoff.id,
      threadId: rig.thread.id,
      userId: rig.thread.userId,
      agentSelection: rig.original.selection,
    });
    expect(handoff.initialPromptBakeId).toBe(parent?.initialPromptBakeId);
    expect((await listLocalConversationTurns(rig.repos, handoff.id))[0]).toMatchObject({
      role: "system",
      status: "pending",
    });
  });

  it("starts a different-Agent handoff without carrying the source bake", async () => {
    const rig = await fixture();
    await rig.run();
    rig.levels.write(
      "user",
      "agents/new-writer.md",
      "---\nname: New Writer\nmode: primary\n---\n\nNew writer prompt.",
    );
    await rig.derive.agentCatalog.savePackages(rig.thread.userId, {
      packages: [{ level: "user", folder: "" }],
    });
    const nextAgent = (await rig.derive.agentCatalog.list(rig.thread.userId, {})).agents.find(
      (agent) => agent.slug === "new-writer",
    );
    if (!nextAgent?.selection) throw new Error("New writer unavailable");
    const next = await rig.derive.agentCatalog.resolvePrimary(
      rig.thread.userId,
      nextAgent.selection,
    );
    if (!next.ok) throw new Error("New writer unavailable");
    const sourceCutoff =
      (await turnGraph(rig.repos.turns).listByThread(rig.thread.id)).at(-1) ?? null;
    if (!sourceCutoff) throw new Error("Expected source cutoff turn");
    const { thread: handoff } = await handoffThreadAgent(rig.derive, {
      overrides: NO_OVERRIDES,
      id: crypto.randomUUID(),
      originTurnId: sourceCutoff.id,
      threadId: rig.thread.id,
      userId: rig.thread.userId,
      agentSelection: nextAgent.selection,
    });
    expect(handoff.agentDefinitionRevisionId).toBe(next.revision.id);
    expect(handoff.initialPromptBakeId).toBeNull();
  });

  it("refuses forking or handing off a subagent thread", async () => {
    const rig = await fixture();
    const agent = (
      await rig.derive.agentRevisions.installSource(
        compilePackage({
          coordinate: "fixture/helper",
          files: {
            "mars.toml": '[package]\nname = "helper"\nversion = "0.1.0"\nschema = 1\n',
            "agents/helper.md": "---\nname: Helper\nmode: subagent\n---\n\nHelper.",
          },
        }),
      )
    ).definitions[0];
    const parentTurn = await rig.repos.turns.create({
      threadId: rig.thread.id,
      role: "assistant",
      origin: "assistant",
      status: "complete",
    });
    const child = await rig.repos.threads.createSubagent({
      aiWriteMode: "direct",
      userId: rig.thread.userId,
      projectId: rig.thread.projectId,
      parentThreadId: rig.thread.id,
      rootThreadId: rig.thread.id,
      originTurnId: parentTurn.id,
      spawnDepth: 1,
    });
    await rig.derive.agentRevisions.bindThread(
      child.id,
      agent.id,
      {
        model: "gpt-5.6-luna",
        skills: { load: [], available: [] },
        namedTargets: [],
        agents: {},
        permission: "edit",
      },
      null,
    );
    await expect(
      forkThreadAgent(rig.derive, {
        id: crypto.randomUUID(),
        threadId: child.id,
        userId: child.userId,
        originTurnId: parentTurn.id,
      }),
    ).rejects.toBeInstanceOf(SubagentDerivationError);
    await expect(
      handoffThreadAgent(rig.derive, {
        overrides: NO_OVERRIDES,
        id: crypto.randomUUID(),
        originTurnId: parentTurn.id,
        threadId: child.id,
        userId: child.userId,
        agentSelection: rig.original.selection,
      }),
    ).rejects.toBeInstanceOf(SubagentDerivationError);
  });
});

describe("in-place Agent swaps", () => {
  it("previews a cold reread, keeps the old setup warm until send, and strips only the replay", async () => {
    const model: ModelInfo = {
      id: "claude-opus-5-5",
      provider: "anthropic",
      tokenizer: "o200k",
      displayName: "Opus",
      contextWindow: 100_000,
      maxOutputTokens: 4_096,
      promptCache: { kind: "explicit", shortTtlSeconds: 300, longTtlSeconds: 3600 },
      reasoning: { efforts: ["low", "medium", "high"] },
      wire: "anthropic",
      inputModalities: ["text"],
    };
    const now = Date.now();
    const reply = {
      content: [
        { type: "reasoning" as const, text: "Earlier thinking" },
        { type: "text" as const, text: "Earlier answer" },
      ],
      toolCalls: [],
      finishReason: "end_turn" as const,
      usage: { inputTokens: 50_000, outputTokens: 100 },
      model: model.id,
      provider: model.provider,
      timing: {
        requestStartedAt: new Date(now).toISOString(),
        latencyMs: null,
        timeToFirstTokenMs: null,
        generationMs: null,
      },
    };
    const gateway = Object.assign(
      scriptedGateway({
        results: [reply, { ...reply, content: [{ type: "text", text: "New answer" }] }],
      }),
      { listModels: () => [model] },
    );
    const { derive, levels, repos, run, thread, original } = await fixture(
      undefined,
      undefined,
      gateway,
    );
    const { agentCatalog, agentRevisions } = derive;
    levels.write(
      "user",
      "agents/critic.md",
      "---\nname: Critic\nmode: primary\n---\n\nCritic instructions.",
    );
    await agentCatalog.savePackages(thread.userId, { packages: [{ level: "user", folder: "" }] });
    const critic = (await agentCatalog.list(thread.userId, {})).agents.find(
      ({ slug }) => slug === "critic",
    )?.selection;
    expect(critic).toBeTruthy();
    const overrides = { model: model.id, effort: null };
    await repos.threads.setOverrides(thread.id, overrides);
    const rateSource = createLayeredTokenRateSource({
      pinnedRates: [
        {
          model: model.id,
          provider: model.provider,
          writer: { input: 5, output: 100, cache_read: 1, cache_write_long: 14 },
          writerSource: "fixture",
        },
      ],
    });
    async function preview(
      candidate: ThreadSwapPreviewRequest = {},
      nowMs = now,
      id = thread.id,
      runnerPolicy?: { claude?: boolean },
    ) {
      const current = await repos.threads.findById(id);
      if (!current) throw new Error("Missing preview thread");
      return previewThreadSwap(
        {
          repos,
          resolveCandidateSetup: agentCatalog.previewThreadAgent,
          rateSource,
          resolveDispatchModel: () => model,
          offeredModel: () => model,
          margin: BILLING_MARGIN,
          hasRunnerSession: async (sessionId) => sessionId === "s1",
          ...(runnerPolicy?.claude
            ? {
                sandboxHostConfigured: true,
                devForceRunner: "claude" as const,
              }
            : {}),
        },
        current,
        candidate,
        { nowMs },
      );
    }
    const select = async (agent: ThreadSwapPreviewRequest["agent"]) => {
      const binding = await agentCatalog.selectThreadAgent(thread, agent);
      await agentRevisions.replaceThreadBinding(
        thread.id,
        binding.revision?.id ?? null,
        binding.configuration,
        {},
      );
    };
    const epochs = async () =>
      (await listLocalConversationTurns(repos, thread.id)).filter((turn) =>
        isPromptEpochMetadata(turn.metadata),
      );
    expect(await preview()).toEqual({
      cacheState: "cold",
      estimatedExtraInputCredits: null,
      previousWarmSetup: null,
      contextDegradation: "none",
    });
    const first = await run();
    const { thread: fork } = await forkThreadAgent(derive, {
      id: crypto.randomUUID(),
      threadId: thread.id,
      userId: thread.userId,
      originTurnId: first.executionTurnId,
    });
    expect((await preview({}, now, fork.id)).cacheState).toBe("warm");
    expect(await preview({}, now, thread.id, { claude: true })).toMatchObject({
      cacheState: "cold",
      contextDegradation: "history_converted",
    });
    const ranOn = (runnerKind: string, throughTurnId = first.executionTurnId) =>
      db
        .update(turns)
        .set({
          runnerKind,
          externalSessionRef:
            runnerKind === "loop" ? null : { harness: runnerKind, sessionId: "s1", throughTurnId },
        })
        .where(eq(turns.id, first.executionTurnId));
    await ranOn("claude");
    expect(await preview({}, now, thread.id, { claude: true })).toMatchObject({
      cacheState: "warm",
      contextDegradation: "none",
    });
    expect(await preview({}, now, fork.id, { claude: true })).toMatchObject({
      contextDegradation: "none",
    });
    const advanced = crypto.randomUUID();
    await db.insert(turns).values({
      id: advanced,
      threadId: thread.id,
      parentTurnId: first.executionTurnId,
      position: 1_000,
      role: "assistant",
      origin: "assistant",
      status: "complete",
      runnerKind: "claude",
      externalSessionRef: { harness: "claude", sessionId: "s1", throughTurnId: advanced },
    });
    expect(await preview({}, now, fork.id, { claude: true })).toMatchObject({
      cacheState: "cold",
      contextDegradation: "none",
    });
    await db.delete(turns).where(eq(turns.id, advanced));
    expect(await preview()).toMatchObject({
      cacheState: "cold",
      contextDegradation: "history_converted",
      previousWarmSetup: { runnerKind: "claude" },
    });
    await ranOn("claude", crypto.randomUUID());
    expect(await preview({}, now, thread.id, { claude: true })).toMatchObject({
      cacheState: "cold",
      contextDegradation: "none",
    });
    await ranOn("loop");
    expect(await preview({}, now + 3_600_000)).toMatchObject({
      cacheState: "cold",
      previousWarmSetup: null,
      estimatedExtraInputCredits: 75,
    });

    await select(critic);
    expect(await preview()).toMatchObject({
      cacheState: "cold",
      estimatedExtraInputCredits: 75,
      contextDegradation: "reasoning_dropped",
      previousWarmSetup: {
        agentSlug: original.selection.slug,
        definitionRevisionId: original.selection.definitionRevisionId,
        modelId: model.id,
      },
    });
    expect(await preview({ agent: original.selection })).toMatchObject({
      cacheState: "warm",
      estimatedExtraInputCredits: null,
      previousWarmSetup: null,
    });
    await select(original.selection);
    expect((await preview()).cacheState).toBe("warm");
    expect(await epochs()).toHaveLength(0);

    await select(critic);
    await run();
    expect(await epochs()).toHaveLength(1);
    const sent = gateway.requests[1]?.messages;
    const assistantParts = sent?.flatMap((message) =>
      message.role === "assistant" ? message.content : [],
    );
    expect(assistantParts).toContainEqual({ type: "text", text: "Earlier answer" });
    expect(assistantParts).not.toContainEqual({ type: "reasoning", text: "Earlier thinking" });
    expect(JSON.stringify(sent)).toContain("Critic instructions.");
    const earlier = await repos.blocks.listByTurn(first.executionTurnId);
    expect(earlier.some((block) => block.blockType === "reasoning")).toBe(true);
    expect(await preview()).toMatchObject({
      cacheState: "warm",
      previousWarmSetup: null,
      contextDegradation: "none",
    });
  });

  it("projects prior claude turns into loop context with one-line tool receipts and no reasoning", async () => {
    const gateway = scriptedGateway({
      results: [
        {
          content: [{ type: "text", text: "Loop follow-up" }],
          toolCalls: [],
          finishReason: "end_turn",
          usage: { inputTokens: 10, outputTokens: 5 },
          model: "gpt-5.6-luna",
          provider: "openai",
        },
      ],
    });
    const rig = await runtimeScenario(db, { gateway });
    const { thread, orchestrator, repos } = rig;
    const userTurnId = crypto.randomUUID();
    const claudeTurnId = crypto.randomUUID();

    await db.insert(turns).values([
      {
        id: userTurnId,
        threadId: thread.id,
        position: 1,
        role: "user",
        origin: "writer",
        status: "complete",
        runnerKind: "loop",
      },
      {
        id: claudeTurnId,
        threadId: thread.id,
        parentTurnId: userTurnId,
        position: 2,
        role: "assistant",
        origin: "assistant",
        status: "complete",
        runnerKind: "claude",
        externalSessionRef: {
          harness: "claude",
          sessionId: "s-claude",
          throughTurnId: claudeTurnId,
        },
      },
    ]);
    await db
      .update(threads)
      .set({ activeLeafTurnId: claudeTurnId })
      .where(eq(threads.id, thread.id));
    await repos.blocks.create({
      turnId: userTurnId,
      blockType: "text",
      sequence: 0,
      content: { text: "Tighten the opening." },
      textContent: "Tighten the opening.",
      status: "complete",
    });
    await repos.blocks.create({
      turnId: claudeTurnId,
      blockType: "reasoning",
      sequence: 0,
      content: { text: "Claude internal thinking." },
      textContent: "Claude internal thinking.",
      status: "complete",
    });
    await repos.blocks.create({
      turnId: claudeTurnId,
      blockType: "tool_use",
      sequence: 1,
      content: {
        toolCallId: "toolu_1",
        toolName: "edit",
        input: { path: "manuscript/chapter-1" },
      },
      status: "complete",
    });
    await repos.blocks.create({
      turnId: claudeTurnId,
      blockType: "tool_result",
      sequence: 2,
      content: {
        toolCallId: "toolu_1",
        content: [{ type: "text", text: "Edited manuscript/chapter-1" }],
        result: { ok: true },
        isError: false,
      },
      status: "complete",
    });
    await repos.blocks.create({
      turnId: claudeTurnId,
      blockType: "text",
      sequence: 3,
      content: { text: "Done tightening chapter 1." },
      textContent: "Done tightening chapter 1.",
      status: "complete",
    });

    const handle = await orchestrator.prepare({ threadId: thread.id, userText: "Now continue." });
    expect((await handle.execute()).status).toBe("complete");

    const sent = gateway.requests[0]?.messages ?? [];
    const assistantMessages = sent.filter((message) => message.role === "assistant");
    expect(assistantMessages).toEqual([
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "[edit: manuscript/chapter-1 → ok]\nDone tightening chapter 1.",
          },
        ],
      },
    ]);
    expect(sent.some((message) => message.role === "tool")).toBe(false);
    expect(JSON.stringify(sent)).not.toContain("Claude internal thinking.");
  });
});
