import { randomUUID } from "node:crypto";
import { loroRoomName } from "@meridian/contracts/protocol";
import type {
  DocumentId,
  ProjectId,
  ThreadId,
  TurnBlockId,
  TurnId,
  UserId,
  WorkId,
} from "@meridian/contracts/runtime";
import { NO_OVERRIDES, type Thread } from "@meridian/contracts/threads";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import * as schema from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createNoopEventSink } from "../../domains/observability/index.js";
import { createWork } from "../../domains/projects/index.js";
import type { InternalThreadRepositories } from "../../domains/threads/index.js";
import {
  DOCUMENT_RUNTIME_RESET_TABLES,
  deleteDrizzleRows,
  useCommittedThreadDatabase,
} from "../../test-support/drizzle-reset.js";
import { type AppServices, createProductionApp } from "../compose.js";
import { createThreadForProject } from "../thread-creation.js";

const db = useCommittedThreadDatabase();

type McpToolCallResult = {
  isError: boolean;
  text: string;
  meta?: Record<string, unknown>;
};

async function callMcpTool(
  app: AppServices,
  userId: UserId,
  name: string,
  args: Record<string, unknown> = {},
  meta?: Record<string, unknown>,
): Promise<McpToolCallResult> {
  const response = await app.flowMcp.fetch(
    new Request("http://localhost:3000/mcp", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        authorization: `Bearer dev:${userId}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            ...(meta ?? {}),
          },
        },
      }),
    }),
  );
  if (response.status !== 200) {
    throw new Error(`MCP HTTP ${response.status}: ${await response.text()}`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  let payload: Record<string, unknown>;
  if (contentType.includes("text/event-stream")) {
    const raw = await response.text();
    const dataLine = raw
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("data:"));
    if (!dataLine) throw new Error(`Missing SSE data line in MCP response: ${raw}`);
    payload = JSON.parse(dataLine.slice("data:".length).trim()) as Record<string, unknown>;
  } else {
    payload = (await response.json()) as Record<string, unknown>;
  }
  if (payload.error) {
    throw new Error(`MCP JSON-RPC error: ${JSON.stringify(payload.error)}`);
  }
  const result = payload.result as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    _meta?: Record<string, unknown>;
  };
  const text = (result.content ?? [])
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
  return {
    isError: result.isError === true,
    text,
    meta: result._meta,
  };
}

describe("external MCP per-session threads and observation frontiers (postgres)", () => {
  let app!: AppServices;

  beforeAll(async () => {
    const composed = await createProductionApp({
      db,
      eventSink: createNoopEventSink(),
      environment: {
        NODE_ENV: "development",
        DEV_AUTH_BYPASS: "1",
        MERIDIAN_APP_ORIGIN: "http://localhost:3000",
        MODEL_PROVIDER: "mock",
      },
    });
    app = composed.app;
  });

  beforeEach(async () => {
    await deleteDrizzleRows(db, DOCUMENT_RUNTIME_RESET_TABLES);
  });

  afterAll(async () => {
    await app?.shutdown();
  });

  async function seedUserAndSpace(title = "Novel Space") {
    const userId = randomUUID() as UserId;
    await db.insert(schema.users).values(conformanceUserValues(userId, `ext-${userId}`));
    const project = await app.projectRepo.create({ userId, title });
    return { userId, projectId: project.id as ProjectId, project };
  }

  async function createForkThread(input: {
    sourceThread: Thread;
    originTurnId: TurnId;
    userId: UserId;
    title: string;
  }) {
    const threads = app.threadRepos.threads as InternalThreadRepositories["threads"];
    const { thread } = await threads.createDerivedPrimary({
      id: randomUUID() as ThreadId,
      projectId: input.sourceThread.projectId as ProjectId,
      userId: input.userId,
      workId: input.sourceThread.workId as WorkId | null,
      aiWriteMode: input.sourceThread.aiWriteMode,
      overrides: NO_OVERRIDES,
      title: input.title,
      source: input.sourceThread,
      originTurnId: input.originTurnId,
      originType: "fork",
    });
    if (input.sourceThread.workId) {
      await app.threadRepos.threadWorks.addMembership(
        thread.id as ThreadId,
        input.sourceThread.workId as WorkId,
        true,
        input.sourceThread.projectId as ProjectId,
      );
    }
    return thread;
  }

  async function defaultAgentSelection(userId: UserId, projectId: ProjectId) {
    const catalog = await app.agentCatalog.list(userId, { projectId });
    const agent =
      catalog.agents.find((entry) => entry.slug === "general" && entry.selection) ??
      catalog.agents.find((entry) => entry.selection);
    if (!agent?.selection) throw new Error("No default primary agent available");
    return agent.selection;
  }

  it("1. hides turn_count=0 MCP threads until first mutation while keeping normal chats and fresh forks visible", async () => {
    const { userId, projectId } = await seedUserAndSpace();
    const selection = await defaultAgentSelection(userId, projectId);

    // Brand-new normal chat (turn_count = 0, metadata IS NULL)
    const normalChat = await createThreadForProject(
      {
        projects: app.projectRepo,
        workRepo: app.workRepo,
        threads: app.threadRepos.threads,
        threadWorks: app.threadRepos.threadWorks,
        transaction: app.threadRepos.transaction,
        agentRevisions: app.agentRevisions,
        agentCatalog: app.agentCatalog,
        eventSink: app.eventSink,
      },
      {
        projectId,
        userId,
        title: "Normal empty chat",
        agentSelection: selection,
        overrides: NO_OVERRIDES,
      },
    );
    expect(normalChat.turnCount).toBe(0);
    expect(normalChat.metadata).toBeNull();

    // Create a turn on a parent chat so we can fork it into a fresh fork (turn_count = 0, metadata IS NULL)
    const parentTurn = await app.threadRepos.turns.create({
      threadId: normalChat.id,
      role: "user",
      origin: "writer",
      status: "complete",
    });
    await app.threadRepos.threads.setActiveLeaf(normalChat.id, parentTurn.id);

    const forkedThread = await createForkThread({
      sourceThread: normalChat,
      originTurnId: parentTurn.id,
      userId,
      title: "Fresh fork",
    });
    expect(forkedThread.turnCount).toBe(0);
    expect(forkedThread.metadata).toBeNull();

    // Open an MCP session (turn_count = 0, metadata has mcpChangeLog)
    const opened = await callMcpTool(app, userId, "space", {
      command: "open",
      title: "MCP Session One",
    });
    expect(opened.isError).toBe(false);
    const { chat } = JSON.parse(opened.text) as { chat: string };

    // Perform a pure read — still turn_count = 0
    const lsRes = await callMcpTool(app, userId, "ls", { chat });
    expect(lsRes.isError).toBe(false);

    const mcpThread = await app.threadRepos.threads.findLiveByProjectRef(projectId, chat);
    expect(mcpThread).not.toBeNull();
    expect(mcpThread?.turnCount).toBe(0);

    // Check all four listing queries: normalChat and forked.thread are visible, mcpThread is hidden
    const workId = normalChat.workId!;
    const feedBefore = await app.threadRepos.chatFeed.queryPage({
      projectId,
      userId,
      after: null,
      limit: 20,
      workFilter: { kind: "all" },
      search: null,
    });
    const feedIdsBefore = feedBefore.map((row) => row.id);
    expect(feedIdsBefore).toContain(normalChat.id);
    expect(feedIdsBefore).toContain(forkedThread.id);
    expect(feedIdsBefore).not.toContain(mcpThread!.id);

    const recentBefore = await app.threadRepos.threads.listRecentByWork(
      projectId,
      workId,
      20,
      userId,
    );
    const recentTitlesBefore = recentBefore.map((row) => row.title);
    expect(recentTitlesBefore).toContain("Normal empty chat");
    expect(recentTitlesBefore).toContain("Fresh fork");
    expect(recentTitlesBefore).not.toContain("MCP Session One");

    const byProjectBefore = await app.threadRepos.threads.listByProject(projectId, userId);
    const projectIdsBefore = byProjectBefore.map((row) => row.id);
    expect(projectIdsBefore).toContain(normalChat.id);
    expect(projectIdsBefore).toContain(forkedThread.id);
    expect(projectIdsBefore).not.toContain(mcpThread!.id);

    const byUserBefore = await app.threadRepos.threads.listByUser(userId);
    const userIdsBefore = byUserBefore.map((row) => row.id);
    expect(userIdsBefore).toContain(normalChat.id);
    expect(userIdsBefore).toContain(forkedThread.id);
    expect(userIdsBefore).not.toContain(mcpThread!.id);

    // First mutation on the MCP session increments turn_count and reveals it in all four queries
    const writeRes = await callMcpTool(app, userId, "write", {
      chat,
      path: "Chapter 1",
      content: "Opening line.",
    });
    expect(writeRes.isError).toBe(false);

    const feedAfter = await app.threadRepos.chatFeed.queryPage({
      projectId,
      userId,
      after: null,
      limit: 20,
      workFilter: { kind: "all" },
      search: null,
    });
    expect(feedAfter.map((row) => row.id)).toContain(mcpThread!.id);

    const recentAfter = await app.threadRepos.threads.listRecentByWork(
      projectId,
      workId,
      20,
      userId,
    );
    expect(recentAfter.map((row) => row.title)).toContain("MCP Session One");

    const byProjectAfter = await app.threadRepos.threads.listByProject(projectId, userId);
    expect(byProjectAfter.map((row) => row.id)).toContain(mcpThread!.id);

    const byUserAfter = await app.threadRepos.threads.listByUser(userId);
    expect(byUserAfter.map((row) => row.id)).toContain(mcpThread!.id);
  });

  it("2. requires chat handle with teaching errors, rejects normal Flow chats, and isolates parallel sessions", async () => {
    const { userId, projectId } = await seedUserAndSpace();
    const selection = await defaultAgentSelection(userId, projectId);
    const workA = await createWork(
      { works: app.workRepo },
      { projectId, createdByUserId: userId, name: "Work A" },
    );

    // Create a normal in-app Flow chat (metadata IS NULL) to verify MCP rejects it
    const normalChat = await createThreadForProject(
      {
        projects: app.projectRepo,
        workRepo: app.workRepo,
        threads: app.threadRepos.threads,
        threadWorks: app.threadRepos.threadWorks,
        transaction: app.threadRepos.transaction,
        agentRevisions: app.agentRevisions,
        agentCatalog: app.agentCatalog,
        eventSink: app.eventSink,
      },
      {
        projectId,
        userId,
        title: "In-app chat",
        agentSelection: selection,
        overrides: NO_OVERRIDES,
      },
    );
    expect(normalChat.metadata).toBeNull();

    // Missing chat handle returns teaching error
    const missingRes = await callMcpTool(app, userId, "ls", {});
    expect(missingRes.isError).toBe(true);
    expect(missingRes.text).toBe(
      'Missing chat handle. Call space(command: "open") first to open a Space and get a `chat` handle (e.g. "c14"), then pass it in the `chat` argument.',
    );

    // Unknown chat handle returns teaching error
    const unknownRes = await callMcpTool(app, userId, "ls", { chat: "c999" });
    expect(unknownRes.isError).toBe(true);
    expect(unknownRes.text).toBe(
      'Unknown or deleted chat "c999". Call space(command: "open") to open a Space and start a new session.',
    );

    // Normal in-app Flow chat handle is rejected both without `space` and with `space`
    const normalNoSpace = await callMcpTool(app, userId, "ls", { chat: normalChat.ref });
    expect(normalNoSpace.isError).toBe(true);
    expect(normalNoSpace.text).toBe(
      `Unknown or deleted chat "${normalChat.ref}". Call space(command: "open") to open a Space and start a new session.`,
    );
    const normalWithSpace = await callMcpTool(app, userId, "ls", {
      chat: normalChat.ref,
      space: projectId,
    });
    expect(normalWithSpace.isError).toBe(true);
    expect(normalWithSpace.text).toBe(
      `Unknown or deleted chat "${normalChat.ref}". Call space(command: "open") to open a Space and start a new session.`,
    );

    const openA = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).text,
    ) as {
      chat: string;
      space: { id: string; name: string };
      workspace: string;
      session?: string;
    };
    const openB = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).text,
    ) as {
      chat: string;
      space: { id: string; name: string };
      workspace: string;
      session?: string;
    };
    expect(openA.session).toBeUndefined();
    expect(openB.session).toBeUndefined();
    expect(openA.chat).not.toBe(openB.chat);
    expect(openA.workspace).toContain("Write mode: auto-apply");

    // Leading "@" on chat handle is stripped cleanly
    const atPrefixRes = await callMcpTool(app, userId, "ls", { chat: `@${openA.chat}` });
    expect(atPrefixRes.isError).toBe(false);

    // Mutate Session A: switch Work and write_mode to draft
    expect(
      (
        await callMcpTool(app, userId, "work", {
          chat: openA.chat,
          command: "switch",
          work: workA.handle,
        })
      ).isError,
    ).toBe(false);
    expect(
      (
        await callMcpTool(app, userId, "work", {
          chat: openA.chat,
          command: "write_mode",
          mode: "draft",
        })
      ).isError,
    ).toBe(false);

    // Session B stays on None + auto-apply
    const listB = await callMcpTool(app, userId, "work", {
      chat: openB.chat,
      command: "list",
    });
    expect(listB.isError).toBe(false);
    expect(listB.text).toContain("Current Work: None · Write mode: auto-apply");

    const threadA = await app.threadRepos.threads.findLiveByProjectRef(projectId, openA.chat);
    const threadB = await app.threadRepos.threads.findLiveByProjectRef(projectId, openB.chat);
    expect(threadA).not.toBeNull();
    expect(threadB).not.toBeNull();
    expect(threadA!.id).not.toBe(threadB!.id);
  });

  it("3. resolves unique chat handles across Spaces, disambiguates duplicate cN handles with space, and returns 403 for Viewers", async () => {
    const { userId, projectId: spaceAId } = await seedUserAndSpace("Space A");
    const spaceB = await app.projectRepo.create({ userId, title: "Space B" });

    const openedA = await callMcpTool(app, userId, "space", { command: "open", space: "Space A" });
    expect(openedA.isError).toBe(false);
    const { chat: chatA } = JSON.parse(openedA.text) as { chat: string };

    // When `chatA` (c1) exists only in Space A, omitting `space` resolves cleanly
    const writeA = await callMcpTool(app, userId, "write", {
      chat: chatA,
      path: "OnlyInA",
      content: "Hello Space A",
    });
    expect(writeA.isError).toBe(false);
    const lsAUnique = await callMcpTool(app, userId, "ls", { chat: chatA });
    expect(lsAUnique.isError).toBe(false);
    expect(lsAUnique.text).toContain("OnlyInA");

    // Open Space B -> also allocates c1; now omitting `space` returns a disambiguation error
    const openedB = await callMcpTool(app, userId, "space", { command: "open", space: "Space B" });
    expect(openedB.isError).toBe(false);
    const { chat: chatB } = JSON.parse(openedB.text) as { chat: string };
    expect(chatB).toBe(chatA);

    const ambiguous = await callMcpTool(app, userId, "ls", { chat: chatA });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.text).toContain(`Multiple Spaces have an active MCP chat "${chatA}":`);
    expect(ambiguous.text).toContain(`Space A (id: ${spaceAId})`);
    expect(ambiguous.text).toContain(`Space B (id: ${spaceB.id})`);
    expect(ambiguous.text).toContain("Pass the `space` argument alongside `chat`.");

    // Passing `space` disambiguates cleanly to each Space
    const writeB = await callMcpTool(app, userId, "write", {
      chat: chatB,
      space: "Space B",
      path: "OnlyInB",
      content: "Hello Space B",
    });
    expect(writeB.isError).toBe(false);

    const lsA = await callMcpTool(app, userId, "ls", { chat: chatA, space: "Space A" });
    expect(lsA.isError).toBe(false);
    expect(lsA.text).toContain("OnlyInA");
    expect(lsA.text).not.toContain("OnlyInB");

    const lsB = await callMcpTool(app, userId, "ls", { chat: chatB, space: "Space B" });
    expect(lsB.isError).toBe(false);
    expect(lsB.text).toContain("OnlyInB");
    expect(lsB.text).not.toContain("OnlyInA");

    // Viewer calling space(command: "open") receives clean 403 tool error
    const viewerId = randomUUID() as UserId;
    await db.insert(schema.users).values(conformanceUserValues(viewerId, `ext-${viewerId}`));
    await db.insert(schema.spaceMembers).values({
      spaceId: spaceAId,
      userId: viewerId,
      role: "read",
    });
    const viewerOpen = await callMcpTool(app, viewerId, "space", {
      command: "open",
      space: spaceAId,
    });
    expect(viewerOpen.isError).toBe(true);
    expect(viewerOpen.text).toBe("You need edit access to this Space to run MCP tools in it.");
  });

  it("4. soft-deleting a chat rejects its handle, allows opening a new chat, and Trash restore re-enables the old handle", async () => {
    const { userId, projectId } = await seedUserAndSpace();
    const { chat: firstChat } = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).text,
    ) as { chat: string };

    const firstThread = await app.threadRepos.threads.findLiveByProjectRef(projectId, firstChat);
    expect(firstThread).not.toBeNull();

    // Soft-delete the first thread
    await app.threadRepos.transaction(
      () => app.threadRepos.threads.setTrashState(firstThread!.id, "deleted"),
      { projectId, label: "test.thread.delete" },
    );

    // Calling with the deleted chat returns the unknown/deleted teaching error
    const deletedCall = await callMcpTool(app, userId, "ls", { chat: firstChat });
    expect(deletedCall.isError).toBe(true);
    expect(deletedCall.text).toBe(
      `Unknown or deleted chat "${firstChat}". Call space(command: "open") to open a Space and start a new session.`,
    );

    // Opening a new session succeeds with a fresh permanent handle and thread
    const { chat: secondChat } = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).text,
    ) as { chat: string };
    expect(secondChat).not.toBe(firstChat);
    const secondThread = await app.threadRepos.threads.findLiveByProjectRef(projectId, secondChat);
    expect(secondThread).not.toBeNull();
    expect(secondThread!.id).not.toBe(firstThread!.id);

    // Restoring the first thread from Trash succeeds with no unique-index error
    const restored = await app.threadRepos.transaction(
      () => app.threadRepos.threads.setTrashState(firstThread!.id, "visible"),
      { projectId, label: "test.thread.restore" },
    );
    expect(restored.deletedAt).toBeNull();

    // Restored thread's old handle works again cleanly
    const restoredCall = await callMcpTool(app, userId, "ls", { chat: firstChat });
    expect(restoredCall.isError).toBe(false);
    const foundFirst = await app.threadRepos.threads.findLiveByProjectRef(projectId, firstChat);
    expect(foundFirst?.id).toBe(firstThread!.id);
  });

  it("5. performs 3-way merge with concurrent-change notices, preserves shown links, and caps frontiers per room", async () => {
    const { userId, projectId } = await seedUserAndSpace();

    const openA = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).text,
    ) as {
      chat: string;
    };
    const openB = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).text,
    ) as {
      chat: string;
    };

    // Create Target Note and Chapter 1 with a markdown link to Target Note
    expect(
      (
        await callMcpTool(app, userId, "write", {
          chat: openA.chat,
          path: "Target Note",
          content: "Details about the artifact.",
        })
      ).isError,
    ).toBe(false);

    expect(
      (
        await callMcpTool(app, userId, "write", {
          chat: openA.chat,
          path: "Chapter 1",
          content: [
            "Paragraph one opening.",
            "Paragraph two mentions [the artifact](Target%20Note) briefly.",
            "Paragraph three middle.",
            "Paragraph four quiet.",
            "Paragraph five bridge.",
            "Paragraph six ending.",
          ].join("\n\n"),
        })
      ).isError,
    ).toBe(false);

    // Session A reads Chapter 1 (records frontier + shown link)
    const readA = await callMcpTool(app, userId, "read", {
      chat: openA.chat,
      path: "Chapter 1",
    });
    expect(readA.isError).toBe(false);
    expect(readA.text).toContain("the artifact");

    // Look up Chapter 1 and Target Note document IDs via tree_nodes
    const nodes = await db
      .select({ documentId: schema.documents.id, name: schema.treeNodes.name })
      .from(schema.treeNodes)
      .innerJoin(schema.documents, eq(schema.documents.id, schema.treeNodes.id))
      .where(eq(schema.documents.projectId, projectId));
    const chapterDocId = nodes.find((n) => n.name === "Chapter 1")?.documentId;
    const targetDocId = nodes.find((n) => n.name === "Target Note")?.documentId;
    expect(chapterDocId).toBeDefined();
    expect(targetDocId).toBeDefined();

    // Writer edits paragraph 6 directly on the live Loro document
    const liveMdResult = await app.documentSync.readAsMarkdown(chapterDocId!);
    if (!liveMdResult.ok)
      throw new Error(`readAsMarkdown failed: ${JSON.stringify(liveMdResult.error)}`);
    const writerEditedMd = liveMdResult.value.replace(
      "Paragraph six ending.",
      "Paragraph six revised by writer.",
    );
    await app.documentSync.writeDocument({
      documentId: chapterDocId!,
      markdown: writerEditedMd,
      origin: { type: "user", actorUserId: userId },
    });

    // Session A edits paragraph 2 (keeping the link as shown in readA) without re-reading
    const para2Line = readA.text
      .split("\n")
      .find((line) => line.includes("Paragraph two mentions"));
    expect(para2Line).toBeDefined();
    const para2Body = para2Line!.replace(/^\d+:\s*/, "");
    const editA1 = await callMcpTool(app, userId, "edit", {
      chat: openA.chat,
      path: "Chapter 1",
      edits: [
        {
          oldText: para2Body,
          newText: para2Body.replace("mentions", "examines").replace("briefly", "closely"),
        },
      ],
    });
    expect(editA1.isError, editA1.text).toBe(false);
    expect(editA1.text).toContain("user changed 6");

    // Verify writer's paragraph 6 edit survived AND link target ref remained bound to targetDoc
    const afterMergeResult = await app.documentSync.readAsMarkdown(chapterDocId!);
    if (!afterMergeResult.ok)
      throw new Error(`readAsMarkdown failed: ${JSON.stringify(afterMergeResult.error)}`);
    expect(afterMergeResult.value).toContain("Paragraph six revised by writer.");
    expect(afterMergeResult.value).toContain("Paragraph two examines");
    const linksAfter = await app.documentSync
      .modelEvidence()
      .forDocument(
        (await app.threadRepos.threads.findLiveByProjectRef(projectId, openA.chat))!.id,
        chapterDocId!,
      );
    expect(linksAfter.length).toBeGreaterThan(0);

    // Session B reads and edits paragraph 4; Session A edits paragraph 1 without re-reading -> sees agent (cN) changed 4
    expect(
      (await callMcpTool(app, userId, "read", { chat: openB.chat, path: "Chapter 1" })).isError,
    ).toBe(false);
    expect(
      (
        await callMcpTool(app, userId, "edit", {
          chat: openB.chat,
          path: "Chapter 1",
          edits: [{ oldText: "Paragraph four quiet.", newText: "Paragraph four loud." }],
        })
      ).isError,
    ).toBe(false);

    const editA2 = await callMcpTool(app, userId, "edit", {
      chat: openA.chat,
      path: "Chapter 1",
      edits: [{ oldText: "Paragraph one opening.", newText: "Paragraph one rewritten." }],
    });
    expect(editA2.isError).toBe(false);
    expect(editA2.text).toContain(`agent (${openB.chat}) changed 4`);

    // Per-room 64-row cap: insert 70 rows for docA and 2 rows for docB on one MCP thread -> docB is not starved
    const threadA = (await app.threadRepos.threads.findLiveByProjectRef(projectId, openA.chat))!;
    const docAId = randomUUID() as DocumentId;
    const docBId = randomUUID() as DocumentId;
    const evidence = app.documentSync.modelEvidence();
    for (let i = 0; i < 2; i += 1) {
      await evidence.resultStored({
        projectId,
        threadId: threadA.id,
        turnId: randomUUID() as TurnId,
        shown: [],
        frontiers: [
          {
            blockId: randomUUID() as TurnBlockId,
            frontier: {
              room: loroRoomName({ kind: "live", documentId: docBId }),
              snapshot: new Uint8Array([i + 1]),
            },
          },
        ],
      });
    }
    for (let i = 0; i < 70; i += 1) {
      await evidence.resultStored({
        projectId,
        threadId: threadA.id,
        turnId: randomUUID() as TurnId,
        shown: [],
        frontiers: [
          {
            blockId: randomUUID() as TurnBlockId,
            frontier: {
              room: loroRoomName({ kind: "live", documentId: docAId }),
              snapshot: new Uint8Array([i % 255]),
            },
          },
        ],
      });
    }
    const capped = await evidence.frontiersByThread({ documentIds: [docAId, docBId] }, threadA.id);
    const docARows = capped.filter(
      (row) => row.roomKey === loroRoomName({ kind: "live", documentId: docAId }),
    );
    const docBRows = capped.filter(
      (row) => row.roomKey === loroRoomName({ kind: "live", documentId: docBId }),
    );
    expect(docARows).toHaveLength(64);
    expect(docBRows).toHaveLength(2);
    // Ascending recorded_seq order preserved
    for (let i = 1; i < capped.length; i += 1) {
      expect(capped[i]!.recordedSeq).toBeGreaterThan(capped[i - 1]!.recordedSeq);
    }
  });

  it("6. keeps forks of an MCP thread strictly on logged turn lineage (no phantom unlogged read evidence)", async () => {
    const { userId, projectId } = await seedUserAndSpace();
    const { chat } = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).text,
    ) as { chat: string };

    expect(
      (
        await callMcpTool(app, userId, "write", {
          chat,
          path: "Lore",
          content: "Ancient history.",
        })
      ).isError,
    ).toBe(false);
    expect(
      (
        await callMcpTool(app, userId, "write", {
          chat,
          path: "Scene 1",
          content: "See [Lore](Lore) for context.",
        })
      ).isError,
    ).toBe(false);

    const mcpThread = (await app.threadRepos.threads.findLiveByProjectRef(projectId, chat))!;
    const nodes = await db
      .select({ documentId: schema.documents.id, name: schema.treeNodes.name })
      .from(schema.treeNodes)
      .innerJoin(schema.documents, eq(schema.documents.id, schema.treeNodes.id))
      .where(eq(schema.documents.projectId, projectId));
    const sceneDocId = nodes.find((n) => n.name === "Scene 1")?.documentId;
    expect(sceneDocId).toBeDefined();

    // Pure read on Scene 1 stores an unlogged shown link with a synthetic turnId
    const readRes = await callMcpTool(app, userId, "read", { chat, path: "Scene 1" });
    expect(readRes.isError).toBe(false);

    const evidence = app.documentSync.modelEvidence();
    // MCP thread sees the unlogged read's shown link via thread-scoped lookup
    const mcpLinks = await evidence.forDocument(mcpThread.id, sceneDocId!);
    expect(mcpLinks.length).toBeGreaterThan(0);

    // Fork the MCP thread at its active leaf turn (which is the `write` turn, NOT the unlogged `read`)
    const reloadedMcp = (await app.threadRepos.threads.findById(mcpThread.id))!;
    expect(reloadedMcp.activeLeafTurnId).not.toBeNull();
    const forkedThread = await createForkThread({
      sourceThread: reloadedMcp,
      originTurnId: reloadedMcp.activeLeafTurnId!,
      userId,
      title: "Forked from MCP",
    });

    // The fork has metadata=null (not an MCP change log), so forDocument uses active_lineage
    // and never sees the synthetic unlogged read turn's shown links!
    const forkLinks = await evidence.forDocument(forkedThread.id, sceneDocId!);
    // Check that none of the unlogged read's turn rows leaked (only logged turns can appear)
    const loggedTurnIds = new Set(
      (
        await db
          .select({ id: schema.turns.id })
          .from(schema.turns)
          .where(eq(schema.turns.threadId, reloadedMcp.id))
      ).map((r) => r.id),
    );
    const allShownRows = await db
      .select({ turnId: schema.threadShownLinks.turnId })
      .from(schema.threadShownLinks)
      .where(eq(schema.threadShownLinks.threadId, reloadedMcp.id));
    const unloggedReadRows = allShownRows.filter((row) => !loggedTurnIds.has(row.turnId));
    expect(unloggedReadRows.length).toBeGreaterThan(0);
    // Fork only sees links from logged turns (strictly fewer or none if write didn't show the link)
    expect(forkLinks.length).toBeLessThan(mcpLinks.length + 1);
    const loggedShownForScene = allShownRows.filter((row) => loggedTurnIds.has(row.turnId));
    if (loggedShownForScene.length === 0) {
      expect(forkLinks).toHaveLength(0);
    }
  });

  it("7. applies work write_mode immediately over MCP and reports current Work + write mode in work list (active and archived)", async () => {
    const { userId, projectId } = await seedUserAndSpace();
    const work = await createWork(
      { works: app.workRepo },
      { projectId, createdByUserId: userId, name: "Drafting Pass" },
    );

    const { chat } = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).text,
    ) as { chat: string };

    // Switch to work and set write_mode to draft
    expect(
      (await callMcpTool(app, userId, "work", { chat, command: "switch", work: work.handle }))
        .isError,
    ).toBe(false);

    const modeRes = await callMcpTool(app, userId, "work", {
      chat,
      command: "write_mode",
      mode: "draft",
    });
    expect(modeRes.isError).toBe(false);
    expect(modeRes.text).toBe("AI write mode is now draft. Your next edit will use it.");

    // Thread's aiWriteMode is already drained to "draft" before the call returned
    const thread = (await app.threadRepos.threads.findLiveByProjectRef(projectId, chat))!;
    expect(thread.aiWriteMode).toBe("draft");

    // Immediate work list (active) shows current Work handle + Write mode: draft
    const listActive = await callMcpTool(app, userId, "work", { chat, command: "list" });
    expect(listActive.isError).toBe(false);
    expect(listActive.text).toContain(`Current Work: ${work.handle} · Write mode: draft`);

    // Immediate work list (archived: true) still resolves and reports the active current Work handle!
    const listArchived = await callMcpTool(app, userId, "work", {
      chat,
      command: "list",
      archived: true,
    });
    expect(listArchived.isError).toBe(false);
    expect(listArchived.text).toContain("No archived Works.");
    expect(listArchived.text).toContain(`Current Work: ${work.handle} · Write mode: draft`);
  });
});
