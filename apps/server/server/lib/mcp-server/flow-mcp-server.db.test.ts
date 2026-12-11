import type { JsonObject } from "@meridian-flow/runtime/mcp";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { writeMarkdown } from "../../domains/collab/test-support/bound-writes.js";
import { treeSeeder } from "../../test-support/tree-seed.js";
import { flowMcpResponseId } from "./flow-mcp-server.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("Flow MCP server (postgres)", () => {});
} else {
  describe("Flow MCP server (postgres)", async () => {
    const schema = await import("@meridian/database/schema");
    const { conformanceUserValues } = await import(
      "@meridian/database/__test-support__/db-fixtures"
    );
    const { createDb } = await import("@meridian/database");
    const { createMcpClient } = await import("@meridian-flow/runtime/mcp");
    const { deleteDrizzleRows } = await import("../../test-support/drizzle-reset.js");
    const { useComposedRuntimes } = await import("../../test-support/composed-runtime.js");

    const USER_ID = "00000000-0000-4000-8000-000000000c01";
    const PROJECT_ID = "00000000-0000-4000-8000-000000000c02";
    const SOURCE_ID = "00000000-0000-4000-8000-000000000c03";
    const WORK_ID = "00000000-0000-4000-8000-000000000c04";
    const THREAD_ID = "00000000-0000-4000-8000-000000000c05";
    const TURN_ID = "00000000-0000-4000-8000-000000000c06";
    const CHAPTER_ID = "00000000-0000-4000-8000-000000000c07";
    const OTHER_PROJECT_ID = "00000000-0000-4000-8000-000000000c08";
    const CHAPTER = "manuscript/Chapter 1";
    const SCOPE = {
      userId: USER_ID,
      projectId: PROJECT_ID,
      threadId: THREAD_ID,
      turnId: TURN_ID,
    } as never;
    const url = (projectId: string) => `http://flow.test/api/projects/${projectId}/mcp`;

    const db = createDb(DATABASE_URL, { max: 6 });
    afterAll(() => db.close());
    const runtimes = useComposedRuntimes(() => db);

    beforeEach(async () => {
      await deleteDrizzleRows(db, [schema.users]);
      await db.insert(schema.users).values(conformanceUserValues(USER_ID, "flow-mcp"));
      await db.insert(schema.projects).values({
        treeListId: SOURCE_ID,
        id: PROJECT_ID,
        userId: USER_ID,
        name: "Flow MCP",
      });
      await db.insert(schema.works).values([
        { projectId: PROJECT_ID, createdByUserId: USER_ID, name: "No Work", isNoWork: true },
        {
          id: WORK_ID,
          projectId: PROJECT_ID,
          createdByUserId: USER_ID,
          name: "Edits",
          handle: "w1",
        },
      ]);
      await db.insert(schema.treeLists).values({ workId: WORK_ID });
      await treeSeeder(db).folder(SOURCE_ID, "manuscript");
      await treeSeeder(db).document(SOURCE_ID, CHAPTER, { id: CHAPTER_ID });
      await db.insert(schema.threads).values({
        rootThreadId: THREAD_ID,
        id: THREAD_ID,
        projectId: PROJECT_ID,
        createdByUserId: USER_ID,
        title: "External harness",
        kind: "primary",
        aiWriteMode: "direct",
      });
      await db.insert(schema.turns).values({
        id: TURN_ID,
        threadId: THREAD_ID,
        position: 1,
        role: "assistant",
        origin: "assistant",
        status: "streaming",
      });
      await db.insert(schema.threadWorks).values({
        threadId: THREAD_ID,
        workId: WORK_ID,
        projectId: PROJECT_ID,
        isPrimary: true,
      });
    });

    async function start() {
      const runtime = await runtimes.compose();
      await runtime.app.agentRevisions.bindThread(
        THREAD_ID,
        null,
        {
          model: "mock-model",
          skills: { load: [], available: [] },
          namedTargets: [],
          agents: {},
          permission: "edit",
        },
        null,
      );
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CHAPTER_ID,
        markdown: "Kael drew.\n\nKael ran.",
        origin: { type: "user", actorUserId: USER_ID },
        threadId: THREAD_ID,
      });
      const { flowMcp } = runtime.app;
      const fetchFlow = (async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const projectId = new URL(request.url).pathname.split("/")[3] ?? "";
        return flowMcp.fetch(request, projectId);
      }) as typeof fetch;
      const client = createMcpClient({
        clientInfo: { name: "flow-mcp-test", version: "1" },
        fetch: fetchFlow,
      });
      const server = {
        key: "flow",
        spec: {
          transport: "http" as const,
          url: url(PROJECT_ID),
          headers: { authorization: `Bearer ${flowMcp.tokens.mint(SCOPE, 60_000)}` },
        },
      };
      const listing = await client.list(server);
      if (!("tools" in listing)) throw new Error(`listing failed: ${JSON.stringify(listing)}`);
      const call = async (name: string, args: JsonObject) => {
        const tool = listing.tools.find((listed) => listed.name === name);
        if (!tool) throw new Error(`${name} is not listed`);
        const outcome = await client.call(
          server,
          { tool: { name, listed: tool }, arguments: args },
          { timeoutMs: 30_000 },
        );
        if (outcome.kind !== "answered") throw new Error(`${name}: ${JSON.stringify(outcome)}`);
        const content = outcome.reply.content as { type: string; text: string }[];
        return { isError: outcome.isError, text: content.map((part) => part.text).join("\n") };
      };
      return { client, listing, call, flowMcp };
    }

    it("serves Flow's flat tools to a Streamable HTTP client, editing with block identity and Undo", async () => {
      const { client, listing, call } = await start();
      try {
        const names = listing.tools.map((tool) => tool.name);
        for (const name of [
          "read",
          "edit",
          "write",
          "move",
          "delete",
          "undo",
          "ls",
          "grep",
          "work",
          "bash",
        ])
          expect(names).toContain(name);
        expect(names).not.toContain("ask_user");
        for (const tool of listing.tools)
          expect(tool.inputSchema).toMatchObject({ type: "object" });

        const ls = await call("ls", { path: "manuscript/" });
        expect(ls.isError, ls.text).toBe(false);
        expect(ls.text).toContain("Chapter 1");

        const read = await call("read", { path: CHAPTER });
        expect(read.isError, read.text).toBe(false);
        expect(read.text).toContain("1: Kael drew.\n\n2: Kael ran.");

        const edit = await call("edit", {
          path: CHAPTER,
          edits: [{ oldText: "Kael ran.", newText: "Kael fled." }],
        });
        expect(edit.isError, edit.text).toBe(false);
        const handle = edit.text.match(
          /^Edited manuscript\/Chapter 1 \(1 edit, (e\d+), live\)/,
        )?.[1];
        expect(handle, edit.text).toBeDefined();
        expect((await call("read", { path: CHAPTER })).text).toContain("2: Kael fled.");
        expect(
          await db
            .select({
              threadId: schema.documentEdits.threadId,
              responseId: schema.documentEdits.responseId,
            })
            .from(schema.documentEdits)
            .where(eq(schema.documentEdits.turnId, TURN_ID)),
        ).toEqual([{ threadId: THREAD_ID, responseId: flowMcpResponseId(TURN_ID) }]);

        const undo = await call("undo", { path: CHAPTER, edit: handle as string });
        expect(undo.isError, undo.text).toBe(false);
        const after = (await call("read", { path: CHAPTER })).text;
        expect(after).toContain("1: Kael drew.\n\n2: Kael ran.");

        const bash = await call("bash", { command: `wc -w '${CHAPTER}'` });
        expect(bash.isError, bash.text).toBe(false);
        expect(bash.text).toContain(`4 ${CHAPTER}`);
      } finally {
        await client.close();
      }
    });

    it("rejects a missing, forged, expired or wrong-project token", async () => {
      const { client, flowMcp } = await start();
      await client.close();
      await db.insert(schema.projects).values({
        treeListId: "00000000-0000-4000-8000-000000000c09",
        id: OTHER_PROJECT_ID,
        userId: USER_ID,
        name: "Other",
      });
      const post = (projectId: string, token?: string) =>
        flowMcp.fetch(
          new Request(url(projectId), {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          }),
          projectId,
        );
      const valid = flowMcp.tokens.mint(SCOPE, 60_000);
      const [prefix, payload] = valid.split(".");
      expect((await post(PROJECT_ID)).status).toBe(401);
      expect((await post(PROJECT_ID, `${prefix}.${payload}.AAAA`)).status).toBe(401);
      expect((await post(PROJECT_ID, flowMcp.tokens.mint(SCOPE, -1_000))).status).toBe(401);
      await expect(post(OTHER_PROJECT_ID, valid)).rejects.toMatchObject({ status: 403 });
    });
  });
}
