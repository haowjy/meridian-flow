import { randomUUID } from "node:crypto";
import { createReplyMutations } from "@meridian/agent-edit/integration";
import type { ThreadId, UserId } from "@meridian/contracts/runtime";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { FrontierLookups } from "../../domains/runtime/index.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

function settlesWithin<T>(label: string, promise: Promise<T>, ms = 8000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not settle in ${ms}ms`)), ms);
    }),
  ]);
}

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("thread writes onto existing documents (postgres)", () => {});
} else {
  describe("thread writes onto existing documents (postgres)", async () => {
    const { createDb } = await import("@meridian/database");
    const schema = await import("@meridian/database/schema");
    const { conformanceUserValues } = await import(
      "@meridian/database/__test-support__/db-fixtures"
    );
    const { contextPortForThread, resolveThreadContext } = await import(
      "../../domains/context/context-port-resolution.js"
    );
    const { DOCUMENT_RUNTIME_RESET_TABLES, deleteDrizzleRows } = await import(
      "../../test-support/drizzle-reset.js"
    );
    const { bindEditAgent, useComposedRuntimes } = await import(
      "../../test-support/composed-runtime.js"
    );
    const { readThreadContextDocument, writeThreadContextDocument } = await import(
      "../thread-context-route.js"
    );

    const USER_ID = "00000000-0000-4000-8000-000000000b01";
    const PROJECT_ID = "00000000-0000-4000-8000-000000000b02";
    const NO_WORK_ID = "00000000-0000-4000-8000-000000000b03";
    const THREAD_ID = "00000000-0000-4000-8000-000000000b04";
    const TURN_ID = "00000000-0000-4000-8000-000000000b05";
    const DIRECT_WORK_ID = "00000000-0000-4000-8000-000000000b06";
    const DRAFT_WORK_ID = "00000000-0000-4000-8000-000000000b07";

    const db = createDb(DATABASE_URL, { max: 6 });
    const runtimes = useComposedRuntimes(() => db);

    async function createFixture() {
      const runtime = await runtimes.compose();
      const { app } = runtime;
      const routeDeps = {
        contextPorts: app.contextPorts,
        topPrimaryChats: app.contextPorts.topPrimaryChats,
        fileAccess: app.fileAccess,
        threads: app.threadRepos.threads,
        threadWorks: app.threadRepos.threadWorks,
        works: app.workRepo,
        workAuthorityResolver: app.workAuthorityResolver,
      };
      const callTool = async (
        name: string,
        input: Record<string, unknown>,
        frontiers?: FrontierLookups,
      ) => {
        await bindEditAgent(runtime, THREAD_ID);
        return app.toolExecutor.executeTool(
          { id: randomUUID(), name, arguments: input },
          {
            threadId: THREAD_ID,
            turnId: TURN_ID,
            responseIdentity: { modelResponseId: TURN_ID },
            commandOwner: { accountId: USER_ID, projectId: PROJECT_ID } as never,
            lineage: [{ threadId: THREAD_ID as never, permission: "edit" }],
            agentSlug: null,
            ...(frontiers ? { frontiers } : {}),
          },
        );
      };
      const callWrite = (input: Record<string, unknown>) => callTool("write", input);
      return {
        collab: app.documentSync,
        contextPorts: app.contextPorts,
        routeDeps,
        callWrite,
        callTool,
      };
    }

    type Fixture = Awaited<ReturnType<typeof createFixture>>;
    const succeeded = { result: { status: "success" } };

    beforeEach(async () => {
      await deleteDrizzleRows(db, DOCUMENT_RUNTIME_RESET_TABLES);
      await db.insert(schema.users).values(conformanceUserValues(USER_ID, "thread-existing"));
      await db
        .insert(schema.projects)
        .values({ id: PROJECT_ID, userId: USER_ID, name: "Project", slug: "thread-existing" });
      await db.insert(schema.contextSources).values({
        projectId: PROJECT_ID,
        slug: "manuscript",
        scope: "project",
      });
      await db.insert(schema.works).values({
        id: NO_WORK_ID,
        projectId: PROJECT_ID,
        createdByUserId: USER_ID,
        name: "No Work",
        isNoWork: true,
      });
      await db.insert(schema.works).values([
        {
          id: DIRECT_WORK_ID,
          projectId: PROJECT_ID,
          createdByUserId: USER_ID,
          name: "Direct",
          handle: "w1",
        },
        {
          id: DRAFT_WORK_ID,
          projectId: PROJECT_ID,
          createdByUserId: USER_ID,
          name: "Draft",
          handle: "w2",
        },
      ]);
      await db.insert(schema.threads).values({
        rootThreadId: THREAD_ID,
        id: THREAD_ID,
        projectId: PROJECT_ID,
        createdByUserId: USER_ID,
        title: "Thread",
        kind: "primary",
      });
      await db.insert(schema.turns).values({
        id: TURN_ID,
        threadId: THREAD_ID,
        position: 1,
        role: "assistant",
        origin: "assistant",
        status: "complete",
      });
      await db.insert(schema.modelResponses).values({
        id: TURN_ID,
        turnId: TURN_ID,
        sequence: 1,
        provider: "fixture",
        model: "fixture",
        requestMessageCount: 1,
        predictedCacheState: "cold",
        predictedCacheReason: "facts_unavailable",
      });
      await db.insert(schema.threadWorks).values({
        threadId: THREAD_ID,
        workId: NO_WORK_ID,
        projectId: PROJECT_ID,
        isPrimary: true,
      });
    });

    afterAll(async () => {
      await db.close();
    });

    async function seedExisting(fixture: Fixture, path: string) {
      const resolution = await resolveThreadContext(fixture.routeDeps, THREAD_ID);
      if (!resolution) throw new Error("thread did not resolve");
      const port = contextPortForThread(fixture.contextPorts, resolution, {
        destination: { kind: "live" },
      });
      const created = await settlesWithin(
        `seed ${path}`,
        port.createTrackedDocument(`manuscript://${path}`, `Existing ${path}.\n`),
      );
      if (!created.ok || !created.value.documentId) throw new Error(`could not seed ${path}`);
      return created.value.documentId;
    }

    async function bindThread(workId: string) {
      await db
        .update(schema.threadWorks)
        .set({ workId })
        .where(eq(schema.threadWorks.threadId, THREAD_ID));
    }

    it("overwrites an existing document from a draft-mode thread at once", async () => {
      await bindThread(DRAFT_WORK_ID);
      await db
        .update(schema.threads)
        .set({ aiWriteMode: "draft" })
        .where(eq(schema.threads.id, THREAD_ID));
      const fixture = await createFixture();
      const existingId = await seedExisting(fixture, "target.md");

      const frontiers: FrontierLookups = {
        recording: async () => null,
        planning: async () => null,
        planningShown: async () => [],
        reply: createReplyMutations(),
      };
      const read = await fixture.callTool("read", { path: "manuscript://target.md" }, frontiers);
      const observed = read.evidence?.frontier;
      if (!observed) throw new Error("Expected a model read frontier");
      const created = await settlesWithin(
        "create overwrite",
        fixture.callTool(
          "write",
          {
            command: "create",
            path: "manuscript://target.md",
            content: "Created over.",
            overwrite: true,
          },
          { ...frontiers, planning: async (id) => (id === existingId ? observed : null) },
        ),
      );
      expect(created).toMatchObject(succeeded);
      await expect(
        settlesWithin(
          "writer route write",
          writeThreadContextDocument(fixture.routeDeps, {
            threadId: THREAD_ID as ThreadId,
            userId: USER_ID as UserId,
            uri: "manuscript://target.md",
            markdown: "Writer replaced this.\n",
          }),
        ),
      ).resolves.toMatchObject({ documentId: existingId });
    });

    it("writes the authorized document when its old path gains a new occupant", async () => {
      const fixture = await createFixture();
      const original = await seedExisting(fixture, "target.md");
      const { routeDeps } = fixture;
      let replacement = "";
      const result = await writeThreadContextDocument(
        {
          ...routeDeps,
          fileAccess: {
            ...routeDeps.fileAccess,
            async authorize(...args) {
              const grant = await routeDeps.fileAccess.authorize(...args);
              expect(
                await fixture.callWrite({
                  command: "move",
                  from: { path: "manuscript://target.md" },
                  path: "manuscript://renamed.md",
                }),
              ).toMatchObject(succeeded);
              replacement = await seedExisting(fixture, "target.md");
              return grant;
            },
          },
        },
        {
          threadId: THREAD_ID as ThreadId,
          userId: USER_ID as UserId,
          uri: "manuscript://target.md",
          markdown: "Write for the original.\n",
        },
      );
      expect(result).toMatchObject({ documentId: original, uri: "manuscript://renamed" });
      if (!result.uri) throw new Error("Missing landed URI");
      await expect(
        readThreadContextDocument(routeDeps, {
          threadId: THREAD_ID as ThreadId,
          userId: USER_ID as UserId,
          uri: result.uri,
        }),
      ).resolves.toMatchObject({ documentId: original });
      await expect(fixture.collab.readAsMarkdown(original)).resolves.toEqual({
        ok: true,
        value: "Write for the original.\n",
      });
      await expect(fixture.collab.readAsMarkdown(replacement)).resolves.toEqual({
        ok: true,
        value: "Existing target.md.\n",
      });
    });

    it("refuses an unknown Work or scheme in a read as not found", async () => {
      const fixture = await createFixture();
      for (const path of ["scratch://@w99/backstory.md", "skill://story-review/x.md"]) {
        const read = await fixture.callTool("read", { path });
        expect(read.result).toMatchObject({ status: "document_not_found" });
      }
    });
  });
}
