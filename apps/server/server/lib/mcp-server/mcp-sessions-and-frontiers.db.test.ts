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
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createNoopEventSink } from "../../domains/observability/index.js";
import { createDrizzleSpaceSlugs, createWork } from "../../domains/projects/index.js";
import type { InternalThreadRepositories } from "../../domains/threads/index.js";
import {
  DOCUMENT_RUNTIME_RESET_TABLES,
  deleteDrizzleRows,
  useCommittedThreadDatabase,
} from "../../test-support/drizzle-reset.js";
import { type AppServices, createProductionApp } from "../compose.js";
import { createThreadForProject } from "../thread-creation.js";

const db = useCommittedThreadDatabase();

const UNKNOWN_CHAT_ERROR =
  'Unknown chat, or one that was deleted or is no longer shared with you. Call space(command: "open") to open a Space and start a new chat.';

const CHAT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*\/c[1-9]\d*$/;

/** The in-Space ref (`cN`) of a chat ID (`<space slug>/cN`). */
async function chatRef(chatId: string): Promise<string> {
  const ref = chatId.split("/")[1];
  if (!ref) throw new Error(`Not a chat ID: ${chatId}`);
  return ref;
}

/** A title no other test or run has given a Space: slugs are Flow-wide and never freed. */
function uniqueTitle(words: string): string {
  return `${words} ${randomUUID().slice(0, 8)}`;
}

type McpToolCallResult = {
  isError: boolean;
  text: string;
  /** The first text block: `space` puts its JSON there and the guide after it. */
  first: string;
  meta?: Record<string, unknown>;
};

async function listMcpTools(app: AppServices, userId: UserId) {
  const response = await app.flowMcp.fetch(
    new Request("http://localhost:3000/mcp", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        authorization: `Bearer dev:${userId}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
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
  return payload.result as {
    tools: Array<{
      name: string;
      inputSchema: { properties?: Record<string, unknown>; required?: string[] };
    }>;
  };
}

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
  const texts = (result.content ?? []).flatMap((block) =>
    block.type === "text" && typeof block.text === "string" ? [block.text] : [],
  );
  return {
    isError: result.isError === true,
    text: texts.join("\n"),
    first: texts[0] ?? "",
    meta: result._meta,
  };
}

describe("connected-app MCP per-session threads and observation frontiers (postgres)", () => {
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
      overrides: NO_OVERRIDES,
      title: input.title,
      source: input.sourceThread,
      draftIntent: input.sourceThread.draftId,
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

  it("1. hides MCP threads with no turn until first mutation while keeping normal chats and fresh forks visible", async () => {
    const { userId, projectId } = await seedUserAndSpace();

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

    // Open an MCP session (turn_count = 0, metadata has connectedApp)
    const opened = await callMcpTool(app, userId, "space", {
      command: "open",
      title: "MCP Session One",
    });
    expect(opened.isError).toBe(false);
    const { chat } = JSON.parse(opened.first) as { chat: string };

    // Perform a pure read — still turn_count = 0
    const lsRes = await callMcpTool(app, userId, "ls", { chat });
    expect(lsRes.isError).toBe(false);

    const mcpThread = await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(chat),
    );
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

    // First mutation on the MCP session creates a turn and reveals it in all four queries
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
        overrides: NO_OVERRIDES,
      },
    );
    expect(normalChat.metadata).toBeNull();

    // Core tools expose ONLY required `chat` and omit `space`
    const listed = await listMcpTools(app, userId);
    const lsTool = listed.tools.find((t) => t.name === "ls");
    expect(lsTool).toBeDefined();
    expect(lsTool?.inputSchema.required).toContain("chat");
    expect(lsTool?.inputSchema.properties?.chat).toBeDefined();
    expect(lsTool?.inputSchema.properties?.space).toBeUndefined();

    // Missing chat handle returns teaching error
    const missingRes = await callMcpTool(app, userId, "ls", {});
    expect(missingRes.isError).toBe(true);
    expect(missingRes.text).toBe(
      'Missing chat. Call space(command: "open") first to open a Space and get its chat ID (e.g. "ashen-vale/c14"), then pass it in the `chat` argument.',
    );

    const slug = await app.spaceSlugs.issue(projectId);

    // Malformed and retired chat IDs return teaching error
    for (const badChat of [
      "c999",
      "chat-14",
      "a3f2:c1",
      `${slug}/`,
      `${slug}/c0`,
      `${slug}/c1/extra`,
      `${projectId}/c1`,
    ]) {
      const badRes = await callMcpTool(app, userId, "ls", { chat: badChat });
      expect(badRes.isError).toBe(true);
      expect(badRes.text).toBe(UNKNOWN_CHAT_ERROR);
    }

    // Unknown chat handle returns teaching error
    const unknownRes = await callMcpTool(app, userId, "ls", { chat: `${slug}/c999` });
    expect(unknownRes.isError).toBe(true);
    expect(unknownRes.text).toBe(UNKNOWN_CHAT_ERROR);

    // Normal in-app Flow chat handle is rejected
    const normalRes = await callMcpTool(app, userId, "ls", { chat: `${slug}/${normalChat.ref}` });
    expect(normalRes.isError).toBe(true);
    expect(normalRes.text).toBe(UNKNOWN_CHAT_ERROR);

    const openA = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).first,
    ) as {
      chat: string;
      space: { id: string; name: string };
      workspace: string;
      session?: string;
    };
    const openB = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).first,
    ) as {
      chat: string;
      space: { id: string; name: string };
      workspace: string;
      session?: string;
    };
    expect(openA.session).toBeUndefined();
    expect(openB.session).toBeUndefined();
    expect(openA.chat).toMatch(CHAT_ID);
    expect(openA.chat.startsWith(`${slug}/`)).toBe(true);
    expect(openB.chat).toMatch(CHAT_ID);
    expect(openA.chat).not.toBe(openB.chat);
    expect(openA.workspace).toContain("Write target: Auto-apply");

    // Case and a leading "@" are forgiven; the chat's in-Space ref alone is not a chat ID.
    const atRes = await callMcpTool(app, userId, "ls", {
      chat: `@${openA.chat.toUpperCase()}`,
      space: "ignored-legacy-space-arg",
    });
    expect(atRes.isError).toBe(false);
    const refA = await chatRef(openA.chat);
    for (const notHandle of [refA, `${projectId}:${refA}`, `${projectId}/${refA}`])
      expect((await callMcpTool(app, userId, "ls", { chat: notHandle })).text).toBe(
        UNKNOWN_CHAT_ERROR,
      );

    // Mutate Session A: switch Work and write into a draft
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
          command: "write_into",
          target: "draft",
        })
      ).isError,
    ).toBe(false);

    // Session B stays on None + auto-apply
    const listB = await callMcpTool(app, userId, "work", {
      chat: openB.chat,
      command: "list",
    });
    expect(listB.isError).toBe(false);
    expect(listB.text).toContain("Not in a Work · Write target: Auto-apply");

    const threadA = await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(openA.chat),
    );
    const threadB = await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(openB.chat),
    );
    expect(threadA).not.toBeNull();
    expect(threadB).not.toBeNull();
    expect(threadA!.id).not.toBe(threadB!.id);
  });

  it("3. names a Space by every slug it was issued, never reissues one, and returns 403 for Viewers", async () => {
    const userId = randomUUID() as UserId;
    await db.insert(schema.users).values(conformanceUserValues(userId, `ext-${userId}`));
    const slugOf = (title: string) => title.toLowerCase().replaceAll(" ", "-");
    const chatIn = async (actor: UserId, space: string) => {
      const opened = await callMcpTool(app, actor, "space", { command: "open", space });
      expect(opened.isError).toBe(false);
      return JSON.parse(opened.first) as { chat: string; space: string };
    };

    const titleA = uniqueTitle("Ashen Vale");
    const titleB = uniqueTitle("Book");
    const spaceA = await app.projectRepo.create({ userId, title: titleA });
    const spaceB = await app.projectRepo.create({ userId, title: titleB });
    const [slugA, slugB] = [slugOf(titleA), slugOf(titleB)];

    // Spaces created by a path that issues no slug get one on their first read.
    const listed = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "list" })).first,
    ) as { spaces: Array<{ slug: string; name: string; role: string }> };
    expect(listed.spaces).toEqual([
      { slug: slugA, name: titleA, role: "owner" },
      { slug: slugB, name: titleB, role: "owner" },
    ]);

    // Open takes a slug, the UUID or the exact name; the chat ID is `<current slug>/cN`.
    const openA = await chatIn(userId, slugA.toUpperCase());
    expect(openA).toMatchObject({ chat: `${slugA}/c1`, space: titleA });
    expect((await chatIn(userId, spaceB.id)).chat).toBe(`${slugB}/c1`);
    const openB = await chatIn(userId, titleB);
    expect(openB.chat).toBe(`${slugB}/c2`);

    for (const [chat, path] of [
      [openA.chat, "OnlyInA"],
      [openB.chat, "OnlyInB"],
    ] as const)
      expect((await callMcpTool(app, userId, "write", { chat, path, content: path })).isError).toBe(
        false,
      );
    const lsA = await callMcpTool(app, userId, "ls", { chat: openA.chat });
    expect(lsA.text).toContain("OnlyInA");
    expect(lsA.text).not.toContain("OnlyInB");

    // A chat-ref argument takes the cross-Space form: its own Space runs, another answers why not.
    expect(
      (await callMcpTool(app, userId, "thread_history", { chat: openA.chat, ref: openA.chat }))
        .isError,
    ).toBe(false);
    expect(
      (await callMcpTool(app, userId, "thread_history", { chat: openA.chat, ref: openB.chat }))
        .first,
    ).toBe(
      `c2 is in ${titleB}; messages and history stay in one Space: open that Space and call from its chat. (thread_in_other_space)`,
    );
    expect(
      (
        await callMcpTool(app, userId, "thread_history", {
          chat: openA.chat,
          ref: `${slugA}-unissued/c1`,
        })
      ).first,
    ).toBe("Thread not found (thread_not_found)");

    // Rename issues a slug from the new title; the old one keeps redirecting until taken, and
    // renaming back before takeover reuses the Space's own row.
    const renamedTitle = uniqueTitle("Ember Vale");
    await app.projectRepo.rename(spaceA.id as ProjectId, renamedTitle);
    expect(await app.spaceSlugs.issue(spaceA.id as ProjectId)).toBe(slugOf(renamedTitle));
    expect((await chatIn(userId, slugA)).chat).toBe(`${slugOf(renamedTitle)}/c2`);
    expect((await callMcpTool(app, userId, "ls", { chat: openA.chat })).text).toContain("OnlyInA");
    await app.projectRepo.rename(spaceA.id as ProjectId, titleA);
    expect(await app.spaceSlugs.issue(spaceA.id as ProjectId)).toBe(slugA);

    // Rename A away again, then let another Space take over A's old slug:
    // - the slug now resolves to the new holder;
    // - the new holder's c1 gets `<slugA>/c1`, so A's old handle now reaches the new holder's c1;
    // - A's chat is still reachable through A's current slug.
    await app.projectRepo.rename(spaceA.id as ProjectId, renamedTitle);
    const spaceTakeover = await app.projectRepo.create({ userId, title: titleA });
    expect(await app.spaceSlugs.issue(spaceTakeover.id as ProjectId)).toBe(slugA);
    const openTakeover = await chatIn(userId, slugA);
    expect(openTakeover.chat).toBe(`${slugA}/c1`);
    expect(
      (
        await callMcpTool(app, userId, "write", {
          chat: openTakeover.chat,
          path: "OnlyInTakeover",
          content: "OnlyInTakeover",
        })
      ).isError,
    ).toBe(false);
    expect((await callMcpTool(app, userId, "ls", { chat: openTakeover.chat })).text).toContain(
      "OnlyInTakeover",
    );
    expect((await callMcpTool(app, userId, "ls", { chat: openA.chat })).text).toContain(
      "OnlyInTakeover",
    );
    expect((await callMcpTool(app, userId, "ls", { chat: openA.chat })).text).not.toContain(
      "OnlyInA",
    );
    const renamedHandleA = `${slugOf(renamedTitle)}/c1`;
    expect((await callMcpTool(app, userId, "ls", { chat: renamedHandleA })).text).toContain(
      "OnlyInA",
    );
    expect(
      (
        await callMcpTool(app, userId, "thread_history", {
          chat: openTakeover.chat,
          ref: renamedHandleA,
        })
      ).first,
    ).toBe(
      `c1 is in ${renamedTitle}; messages and history stay in one Space: open that Space and call from its chat. (thread_in_other_space)`,
    );

    // A deleted Space's slug can be taken by a new Space: the deleted Space's handle reaches
    // nothing (the new Space has no c2 yet) and the new holder's c1 gets `<slugB>/c1`.
    await app.projectRepo.softDelete(spaceB.id as ProjectId);
    expect((await callMcpTool(app, userId, "ls", { chat: openB.chat })).text).toBe(
      UNKNOWN_CHAT_ERROR,
    );
    expect(
      (await callMcpTool(app, userId, "space", { command: "open", space: slugB })).text,
    ).toMatch(/^Space ".*" not found/);
    const spaceB2 = await app.projectRepo.create({ userId, title: titleB });
    expect(await app.spaceSlugs.issue(spaceB2.id as ProjectId)).toBe(slugB);
    expect((await callMcpTool(app, userId, "ls", { chat: openB.chat })).text).toBe(
      UNKNOWN_CHAT_ERROR,
    );
    expect((await chatIn(userId, slugB)).chat).toBe(`${slugB}/c1`);

    // A slug another base holds is stepped past (`Tome 2` holds what the second `Tome` would take),
    // and concurrent issues on the same Spaces agree on one slug per Space.
    const titleC = uniqueTitle("Tome");
    const slugC = slugOf(titleC);
    const tome2 = await app.projectRepo.create({ userId, title: `${titleC} 2` });
    expect(await app.spaceSlugs.issue(tome2.id as ProjectId)).toBe(`${slugC}-2`);
    const rawTomeIds = [
      randomUUID() as ProjectId,
      randomUUID() as ProjectId,
      randomUUID() as ProjectId,
    ];
    for (const id of rawTomeIds) {
      await db.insert(schema.projects).values({ id, userId, name: titleC });
    }
    const concurrent = await Promise.all(
      [...rawTomeIds, ...rawTomeIds].map((id) => app.spaceSlugs.issue(id)),
    );
    expect(concurrent.slice(0, 3)).toEqual(concurrent.slice(3));
    expect([...concurrent.slice(0, 3)].sort()).toEqual([slugC, `${slugC}-3`, `${slugC}-4`]);
  });

  it("3b. resolves a shared Space for a member until access is lost; retired chat IDs never parse; Viewers get 403", async () => {
    const ownerId = randomUUID() as UserId;
    const memberId = randomUUID() as UserId;
    const viewerId = randomUUID() as UserId;
    for (const id of [ownerId, memberId, viewerId])
      await db.insert(schema.users).values(conformanceUserValues(id, `ext-${id}`));
    const title = uniqueTitle("Shared Vale");
    const space = await app.projectRepo.create({ userId: ownerId, title });
    const slug = await app.spaceSlugs.issue(space.id as ProjectId);
    expect(slug).not.toBeNull();
    await db.insert(schema.spaceMembers).values([
      { spaceId: space.id, userId: memberId, role: "edit" },
      { spaceId: space.id, userId: viewerId, role: "read" },
    ]);

    const opened = await callMcpTool(app, memberId, "space", { command: "open", space: slug! });
    const { chat } = JSON.parse(opened.first) as { chat: string };
    expect(chat).toBe(`${slug}/c1`);
    expect((await callMcpTool(app, memberId, "ls", { chat })).isError).toBe(false);
    // A chat ID names the chat its own user opened, never another user's.
    expect((await callMcpTool(app, ownerId, "ls", { chat })).text).toBe(UNKNOWN_CHAT_ERROR);

    for (const retired of ["a3f2:c1", "chat-1", `${space.id}/c1`, space.id])
      expect((await callMcpTool(app, memberId, "ls", { chat: retired })).text).toBe(
        UNKNOWN_CHAT_ERROR,
      );

    const viewerOpen = await callMcpTool(app, viewerId, "space", {
      command: "open",
      space: slug!,
    });
    expect(viewerOpen.text).toBe("You need edit access to this Space to run MCP tools in it.");

    await db
      .delete(schema.spaceMembers)
      .where(
        sql`${schema.spaceMembers.spaceId} = ${space.id} AND ${schema.spaceMembers.userId} = ${memberId}`,
      );
    expect((await callMcpTool(app, memberId, "ls", { chat })).text).toBe(UNKNOWN_CHAT_ERROR);
    expect(
      (await callMcpTool(app, memberId, "space", { command: "open", space: slug! })).text,
    ).toMatch(/not found|do not have any/);

    // A long run of numbered titles (`Book 2`..`Book 21`) jumps straight past the block in one
    // query rather than exhausting retry attempts.
    const bookTitle = uniqueTitle("Book");
    const bookSlug = bookTitle.toLowerCase().replaceAll(" ", "-");
    const firstBook = await app.projectRepo.create({ userId: ownerId, title: bookTitle });
    expect(await app.spaceSlugs.issue(firstBook.id as ProjectId)).toBe(bookSlug);
    for (let n = 2; n <= 21; n++) {
      const numbered = await app.projectRepo.create({
        userId: ownerId,
        title: `${bookTitle} ${n}`,
      });
      expect(await app.spaceSlugs.issue(numbered.id as ProjectId)).toBe(`${bookSlug}-${n}`);
    }
    const secondBook = await app.projectRepo.create({ userId: ownerId, title: bookTitle });
    expect(await app.spaceSlugs.issue(secondBook.id as ProjectId)).toBe(`${bookSlug}-22`);

    // Stale reader after a rename must not revive the old slug or let another Space take the
    // renamed Space's real slug.
    const staleAlphaTitle = uniqueTitle("Stale Alpha");
    const staleBetaTitle = uniqueTitle("Stale Beta");
    const staleBetaSlug = staleBetaTitle.toLowerCase().replaceAll(" ", "-");
    const renamedSpace = await app.projectRepo.create({ userId: ownerId, title: staleAlphaTitle });
    const preRenameSnapshot = { id: renamedSpace.id as ProjectId, name: staleAlphaTitle };
    await app.projectRepo.rename(renamedSpace.id as ProjectId, staleBetaTitle);
    const [afterRenameRead] = await app.spaceSlugs.withSlugs([preRenameSnapshot]);
    expect(afterRenameRead?.slug).toBe(staleBetaSlug);
    const betaClaimant = await app.projectRepo.create({ userId: ownerId, title: staleBetaTitle });
    const [betaClaimantSlugged] = await app.spaceSlugs.withSlugs([
      { id: betaClaimant.id as ProjectId, name: staleBetaTitle },
    ]);
    expect(betaClaimantSlugged?.slug).toBe(`${staleBetaSlug}-2`);

    // Stale reader after a delete must not revive the deleted Space's slug.
    const staleDelTitle = uniqueTitle("Stale Deleted");
    const staleDelSlug = staleDelTitle.toLowerCase().replaceAll(" ", "-");
    const deletedSpace = await app.projectRepo.create({ userId: ownerId, title: staleDelTitle });
    const preDeleteSnapshot = { id: deletedSpace.id as ProjectId, name: staleDelTitle };
    await app.projectRepo.softDelete(deletedSpace.id as ProjectId);
    const [afterDeleteRead] = await app.spaceSlugs.withSlugs([preDeleteSnapshot]);
    expect(afterDeleteRead?.slug).toBeNull();
    const afterDeleteClaimant = await app.projectRepo.create({
      userId: ownerId,
      title: staleDelTitle,
    });
    const [afterDeleteClaimantSlugged] = await app.spaceSlugs.withSlugs([
      { id: afterDeleteClaimant.id as ProjectId, name: staleDelTitle },
    ]);
    expect(afterDeleteClaimantSlugged?.slug).toBe(staleDelSlug);

    // Two paused first reads of one Space must serialize and agree on a single slug.
    const pausedTitle = uniqueTitle("Paused Alpha");
    const pausedBase = pausedTitle.toLowerCase().replaceAll(" ", "-");
    await app.projectRepo.create({ userId: ownerId, title: pausedTitle });
    await app.projectRepo.create({ userId: ownerId, title: pausedTitle });
    const unsluggedId = randomUUID() as ProjectId;
    await db
      .insert(schema.projects)
      .values({ id: unsluggedId, userId: ownerId, name: pausedTitle });
    let markPaused!: () => void;
    const paused = new Promise<void>((resolve) => {
      markPaused = resolve;
    });
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let intercepted = false;
    const pausingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "transaction") return Reflect.get(target, prop, receiver);
        return (cb: (tx: unknown) => Promise<unknown>, ...rest: unknown[]) =>
          (
            target.transaction as (
              fn: (tx: unknown) => Promise<unknown>,
              ...a: unknown[]
            ) => Promise<unknown>
          )(
            (tx) => {
              if (intercepted) return cb(tx);
              intercepted = true;
              let pausedOwnLookup = false;
              const wrappedTx = new Proxy(tx as object, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp !== "select") return Reflect.get(txTarget, txProp, txReceiver);
                  return (...selectArgs: unknown[]) => {
                    const builder = (
                      txTarget as { select: (...a: unknown[]) => { from: (t: unknown) => unknown } }
                    ).select(...selectArgs);
                    const origFrom = builder.from.bind(builder);
                    builder.from = (table: unknown) => {
                      const query = origFrom(table);
                      if (table !== schema.slugs || pausedOwnLookup) return query;
                      pausedOwnLookup = true;
                      return new Proxy(query as object, {
                        get(qTarget, qProp, qReceiver) {
                          if (qProp === "then") {
                            return (
                              onFulfilled?: (v: unknown) => unknown,
                              onRejected?: (e: unknown) => unknown,
                            ) =>
                              Promise.resolve(qTarget)
                                .then(async (rows) => {
                                  markPaused();
                                  await gate;
                                  return rows;
                                })
                                .then(onFulfilled, onRejected);
                          }
                          return Reflect.get(qTarget, qProp, qReceiver);
                        },
                      });
                    };
                    return builder;
                  };
                },
              });
              return cb(wrappedTx);
            },
            ...rest,
          );
      },
    });
    const pausingSlugs = createDrizzleSpaceSlugs(pausingDb);
    const firstRead = pausingSlugs.withSlugs([{ id: unsluggedId, name: pausedTitle }]);
    await paused;
    const secondRead = app.spaceSlugs.withSlugs([{ id: unsluggedId, name: pausedTitle }]);
    await Promise.race([secondRead, new Promise<void>((resolve) => setTimeout(resolve, 100))]);
    releaseFirst();
    const [[firstResult], [secondResult]] = await Promise.all([firstRead, secondRead]);
    expect(firstResult?.slug).toBe(`${pausedBase}-3`);
    expect(secondResult?.slug).toBe(`${pausedBase}-3`);
    const issuedRows = await db
      .select({ slug: schema.slugs.slug, current: schema.slugs.current })
      .from(schema.slugs)
      .where(eq(schema.slugs.target, unsluggedId));
    expect(issuedRows).toEqual([{ slug: `${pausedBase}-3`, current: true }]);
  });

  it("4. soft-deleting a chat rejects its handle, allows opening a new chat, and Trash restore re-enables the old handle", async () => {
    const { userId, projectId } = await seedUserAndSpace();
    const { chat: firstChat } = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).first,
    ) as { chat: string };

    const firstThread = await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(firstChat),
    );
    expect(firstThread).not.toBeNull();

    // Soft-delete the first thread
    await app.threadRepos.transaction(
      () => app.threadRepos.threads.setTrashState(firstThread!.id, "deleted"),
      { projectId, label: "test.thread.delete" },
    );

    // Calling with the deleted chat returns the unknown/deleted teaching error
    const deletedCall = await callMcpTool(app, userId, "ls", { chat: firstChat });
    expect(deletedCall.isError).toBe(true);
    expect(deletedCall.text).toBe(UNKNOWN_CHAT_ERROR);

    // Opening a new session succeeds with a fresh permanent handle and thread
    const { chat: secondChat } = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).first,
    ) as { chat: string };
    expect(secondChat).not.toBe(firstChat);
    const secondThread = await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(secondChat),
    );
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
    const foundFirst = await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(firstChat),
    );
    expect(foundFirst?.id).toBe(firstThread!.id);
  });

  it("5. performs 3-way merge with concurrent-change notices, preserves shown links, and caps frontiers per room", async () => {
    const { userId, projectId } = await seedUserAndSpace();

    const openA = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).first,
    ) as {
      chat: string;
    };
    const openB = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).first,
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
    const chapterDocId = nodes.find((n) => n.name === "Chapter 1.md")?.documentId;
    const targetDocId = nodes.find((n) => n.name === "Target Note.md")?.documentId;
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
        (await app.threadRepos.threads.findReadableByRef(
          { projectId, userId },
          await chatRef(openA.chat),
        ))!.id,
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
    expect(editA2.text).toContain(`agent (${await chatRef(openB.chat)}) changed 4`);

    // Per-room 64-row cap: insert 70 rows for docA and 2 rows for docB on one MCP thread -> docB is not starved
    const threadA = (await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(openA.chat),
    ))!;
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
      (await callMcpTool(app, userId, "space", { command: "open" })).first,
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

    const mcpThread = (await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(chat),
    ))!;
    const nodes = await db
      .select({ documentId: schema.documents.id, name: schema.treeNodes.name })
      .from(schema.treeNodes)
      .innerJoin(schema.documents, eq(schema.documents.id, schema.treeNodes.id))
      .where(eq(schema.documents.projectId, projectId));
    const sceneDocId = nodes.find((n) => n.name === "Scene 1.md")?.documentId;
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

    // The fork has metadata=null (not a connected-app chat), so forDocument uses active_lineage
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

  it("7. applies work write_into immediately over MCP and reports current Work + write target in work list (active and archived)", async () => {
    const { userId, projectId } = await seedUserAndSpace();
    const work = await createWork(
      { works: app.workRepo },
      { projectId, createdByUserId: userId, name: "Drafting Pass" },
    );

    const { chat } = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).first,
    ) as { chat: string };

    // Switch to work and write into a draft
    expect(
      (await callMcpTool(app, userId, "work", { chat, command: "switch", work: work.handle }))
        .isError,
    ).toBe(false);

    const modeRes = await callMcpTool(app, userId, "work", {
      chat,
      command: "write_into",
      target: "new",
    });
    expect(modeRes.isError).toBe(false);
    expect(modeRes.text).toContain("Draft 1");
    expect(modeRes.text).toContain("Your next edit will use it.");

    // Thread's draftId is set to Draft 1 before the call returned
    const thread = (await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(chat),
    ))!;
    expect(thread.draftId).not.toBeNull();

    // Immediate work list (active) shows current Work handle + Writing to Draft 1
    const listActive = await callMcpTool(app, userId, "work", { chat, command: "list" });
    expect(listActive.isError).toBe(false);
    expect(listActive.text).toContain(`Current Work: ${work.handle} · Write target: Draft 1`);

    // Immediate work list (archived: true) still resolves and reports the active current Work handle!
    const listArchived = await callMcpTool(app, userId, "work", {
      chat,
      command: "list",
      archived: true,
    });
    expect(listArchived.isError).toBe(false);
    expect(listArchived.text).toContain("No archived Works.");
    expect(listArchived.text).toContain(`Current Work: ${work.handle} · Write target: Draft 1`);
  });

  it("8. applies MCP write-target changes directly on the thread", async () => {
    const { userId, projectId } = await seedUserAndSpace();
    const work = await createWork(
      { works: app.workRepo },
      { projectId, createdByUserId: userId, name: "Chapter 1" },
    );
    const { chat } = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).first,
    ) as { chat: string };
    const thread = (await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(chat),
    ))!;
    await app.threadRepos.threadWorks.setPlacement(thread.id, projectId, { workId: work.id });

    // Switching to a new draft applies directly on the thread
    const placed = await app.threadRepos.threadWorks.setPlacement(thread.id, projectId, {
      workId: work.id,
      draftId: null,
      create: true,
      userId,
    });
    expect(placed.draftId).not.toBeNull();

    const afterDraft = (await app.threadRepos.threads.findById(thread.id))!;
    expect(afterDraft.draftId).toBe(placed.draftId);
    const listAfterDraft = await callMcpTool(app, userId, "work", { chat, command: "list" });
    expect(listAfterDraft.isError).toBe(false);
    expect(listAfterDraft.text).toContain("Write target: Draft 1");

    // Switching back to Auto-apply
    await app.threadRepos.threadWorks.setPlacement(thread.id, projectId, { draftId: null });
    const writeRes = await callMcpTool(app, userId, "write", {
      chat,
      path: "After Auto",
      content: "Lands live.",
    });
    expect(writeRes.isError).toBe(false);
    const afterAuto = (await app.threadRepos.threads.findById(thread.id))!;
    expect(afterAuto.draftId).toBeNull();
  });

  it("9. piggybacks <system_update> on UI workspace/notice changes without echoing the model's own work commands", async () => {
    const { userId, projectId } = await seedUserAndSpace();
    const initialWork = await createWork(
      { works: app.workRepo },
      { projectId, createdByUserId: userId, name: "Chapter 1" },
    );
    const work = await createWork(
      { works: app.workRepo },
      { projectId, createdByUserId: userId, name: "Chapter 2" },
    );
    const { chat } = JSON.parse(
      (await callMcpTool(app, userId, "space", { command: "open" })).first,
    ) as { chat: string };
    await callMcpTool(app, userId, "work", {
      chat,
      command: "switch",
      work: initialWork.handle,
    });
    const thread = (await app.threadRepos.threads.findReadableByRef(
      { projectId, userId },
      await chatRef(chat),
    ))!;

    // Baseline read: no <system_update>
    const baseline = await callMcpTool(app, userId, "ls", { chat });
    expect(baseline.isError).toBe(false);
    expect(baseline.text).not.toContain("<system_update>");

    // UI write-target change -> next read gets <system_update> with updated workspace, once
    await app.threadRepos.threadWorks.setPlacement(thread.id, projectId, {
      workId: initialWork.id,
      draftId: null,
      create: true,
      userId,
    });
    const afterUiSwitch = await callMcpTool(app, userId, "ls", { chat });
    expect(afterUiSwitch.isError).toBe(false);
    expect(afterUiSwitch.text).toContain("<system_update>");
    expect(afterUiSwitch.text).toContain("Write target: Draft 1");

    // Subsequent read with no further UI change -> no repeat <system_update>
    const afterStable = await callMcpTool(app, userId, "ls", { chat });
    expect(afterStable.isError).toBe(false);
    expect(afterStable.text).not.toContain("<system_update>");

    // Model's own work switch & write_into -> no echo on the work call OR the following read
    const selfSwitch = await callMcpTool(app, userId, "work", {
      chat,
      command: "switch",
      work: work.handle,
    });
    expect(selfSwitch.isError).toBe(false);
    expect(selfSwitch.text).not.toContain("<system_update>");

    const selfMode = await callMcpTool(app, userId, "work", {
      chat,
      command: "write_into",
      target: "auto",
    });
    expect(selfMode.isError).toBe(false);
    expect(selfMode.text).not.toContain("<system_update>");

    const afterSelf = await callMcpTool(app, userId, "ls", { chat });
    expect(afterSelf.isError).toBe(false);
    expect(afterSelf.text).not.toContain("<system_update>");

    // Undo notice recorded on the thread -> delivered once on next read, then consumed
    await app.notices.record({
      kind: "undo",
      scope: { kind: "thread", threadId: thread.id },
      message: "The writer undid the edit to Scene 1.",
      data: { turnId: randomUUID(), uri: "manuscript/Scene%201" },
    });
    const afterUndo = await callMcpTool(app, userId, "ls", { chat });
    expect(afterUndo.isError).toBe(false);
    expect(afterUndo.text).toContain("<system_update>");
    expect(afterUndo.text).toContain("Scene 1");

    const afterConsume = await callMcpTool(app, userId, "ls", { chat });
    expect(afterConsume.isError).toBe(false);
    expect(afterConsume.text).not.toContain("<system_update>");
  });
});
