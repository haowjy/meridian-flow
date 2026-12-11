import { randomUUID } from "node:crypto";
import { createReplyMutations } from "@meridian/agent-edit/integration";
import { type BashResult, toolContentText } from "@meridian/contracts/threads";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { writeMarkdown } from "../../domains/collab/test-support/bound-writes.js";
import { createNoopEventSink } from "../../domains/observability/index.js";
import {
  CreditedBlocks,
  frontierLookup,
  frontierLookupMany,
  recordStoredResult,
  shownNamesLookup,
} from "../../domains/runtime/loop/frontier-recording.js";
import { treeSeeder } from "../../test-support/tree-seed.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("mini-bash over Flow documents (postgres)", () => {});
} else {
  describe("mini-bash over Flow documents (postgres)", async () => {
    const schema = await import("@meridian/database/schema");
    const { conformanceUserValues } = await import(
      "@meridian/database/__test-support__/db-fixtures"
    );
    const { createDb } = await import("@meridian/database");
    const { deleteDrizzleRows } = await import("../../test-support/drizzle-reset.js");
    const { useComposedRuntimes } = await import("../../test-support/composed-runtime.js");

    const USER_ID = "00000000-0000-4000-8000-000000000b01";
    const PROJECT_ID = "00000000-0000-4000-8000-000000000b02";
    const SOURCE_ID = "00000000-0000-4000-8000-000000000b03";
    const WORK_ID = "00000000-0000-4000-8000-000000000b04";
    const THREAD = {
      threadId: "00000000-0000-4000-8000-000000000b05",
      turnId: "00000000-0000-4000-8000-000000000b06",
    };
    const CHAPTER_ID = "00000000-0000-4000-8000-000000000b07";
    const CHAPTER = "manuscript/Chapter 1";
    const db = createDb(DATABASE_URL, { max: 6 });
    afterAll(() => db.close());
    const runtimes = useComposedRuntimes(() => db);

    beforeEach(async () => {
      await deleteDrizzleRows(db, [schema.users]);
      await db.insert(schema.users).values(conformanceUserValues(USER_ID, "mini-bash"));
      await db.insert(schema.projects).values({
        treeListId: SOURCE_ID,
        id: PROJECT_ID,
        userId: USER_ID,
        name: "Mini-bash",
      });
      await db.insert(schema.works).values([
        { projectId: PROJECT_ID, createdByUserId: USER_ID, name: "No Work", isNoWork: true },
        {
          id: WORK_ID,
          projectId: PROJECT_ID,
          createdByUserId: USER_ID,
          name: "Bulk",
          handle: "w1",
        },
      ]);
      await db.insert(schema.treeLists).values({ workId: WORK_ID });
      await treeSeeder(db).folder(SOURCE_ID, "kb");
      await treeSeeder(db).document(SOURCE_ID, CHAPTER, { id: CHAPTER_ID });
      await db.insert(schema.threads).values({
        rootThreadId: THREAD.threadId,
        id: THREAD.threadId,
        projectId: PROJECT_ID,
        createdByUserId: USER_ID,
        title: "Mini-bash",
        kind: "primary",
        aiWriteMode: "direct",
      });
      await db.insert(schema.turns).values({
        id: THREAD.turnId,
        threadId: THREAD.threadId,
        position: 1,
        role: "assistant",
        origin: "assistant",
        status: "complete",
      });
      await db.insert(schema.threadWorks).values({
        threadId: THREAD.threadId,
        workId: WORK_ID,
        projectId: PROJECT_ID,
        isPrimary: true,
      });
    });

    async function start(markdown: string, permission: "read" | "edit" = "edit") {
      const runtime = await runtimes.compose();
      await runtime.app.agentRevisions.bindThread(
        THREAD.threadId,
        null,
        {
          model: "mock-model",
          skills: { load: [], available: [] },
          namedTargets: [],
          agents: {},
          permission,
        },
        null,
      );
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CHAPTER_ID,
        markdown,
        origin: { type: "user", actorUserId: USER_ID },
        threadId: THREAD.threadId,
      });
      const deps = {
        documentEvidence: runtime.app.documentSync.modelEvidence(),
        eventSink: createNoopEventSink(),
      };
      const credited = new CreditedBlocks();
      const owner = { projectId: PROJECT_ID as never, ...THREAD };
      const responseId = await runtimes.insertModelResponse(THREAD);
      const reply = createReplyMutations();
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await runtime.app.toolExecutor.executeTool(
          { id: randomUUID(), name, arguments: args },
          {
            threadId: THREAD.threadId as never,
            turnId: THREAD.turnId as never,
            responseIdentity: { modelResponseId: responseId },
            commandOwner: { accountId: USER_ID as never, projectId: PROJECT_ID as never },
            agentSlug: null,
            shownNames: shownNamesLookup(deps, () => credited.ids(), THREAD),
            frontiers: {
              recording: frontierLookup(deps, () => credited.ids(), THREAD),
              recordingMany: frontierLookupMany(deps, () => credited.ids(), THREAD),
              planning: frontierLookup(deps, () => credited.ids(), THREAD),
              planningShown: async () => [],
              reply,
            },
          },
        );
        const blockId = result.blockId ?? randomUUID();
        if (result.evidence)
          await recordStoredResult(deps, owner, blockId as never, result.evidence);
        credited.add(blockId);
        return result;
      };
      const bash = async (command: string) => {
        const result = await call("bash", { command });
        return {
          ...(result.result as unknown as BashResult),
          text: toolContentText(result.content),
        };
      };
      const text = async (path: string) => toolContentText((await call("read", { path })).content);
      return { runtime, call, bash, text };
    }

    const documentAt = async (call: Awaited<ReturnType<typeof start>>["call"], path: string) => {
      const read = await call("read", { path });
      return (read.metadata as { documentRevisions?: { documentId: string }[] } | undefined)
        ?.documentRevisions?.[0]?.documentId;
    };

    it("coalesces a call's writes into one edit per document, each undoable", async () => {
      const { bash, call, text } = await start("Kael drew.\n\nKael ran.");
      const result = await bash(
        `echo a > kb/notes; echo b >> kb/notes; sed -i 's/Kael/Ash/' '${CHAPTER}'; sed -i 's/ran/fled/' '${CHAPTER}'; cat kb/notes`,
      );
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("a\nb\n");
      expect(result.files).toEqual([
        {
          change: "created",
          path: "kb/notes",
          edit: expect.stringMatching(/^e\d+$/),
          destination: "live",
        },
        {
          change: "edited",
          path: CHAPTER,
          edit: expect.stringMatching(/^e\d+$/),
          destination: "live",
        },
      ]);
      expect(result.text).toMatch(/Edited 1 file: manuscript\/Chapter 1 \(e\d+, live\)\./);
      expect(await text(CHAPTER)).toMatch(/Ash drew\.[\s\S]*Ash fled\./);
      expect(await text("kb/notes")).toMatch(/a[\s\S]*b/);

      const edit = result.files.find((file) => file.path === CHAPTER)?.edit as string;
      const undone = await call("undo", { path: CHAPTER, edit });
      expect(undone.isError).toBeFalsy();
      expect(await text(CHAPTER)).toMatch(/Kael drew\.[\s\S]*Kael ran\./);
    });

    it("keeps a document's identity through mv and copies between lists", async () => {
      const { bash, call } = await start("Kael drew.");
      const moved = await bash(
        `mkdir manuscript/archive && mv '${CHAPTER}' manuscript/archive/ && echo scratch > .meridian/scratch/idea && mv .meridian/scratch/idea kb/idea`,
      );
      expect(moved.exitCode).toBe(0);
      expect(moved.files.filter((file) => file.failed)).toEqual([]);
      expect(await documentAt(call, "manuscript/archive/Chapter 1")).toBe(CHAPTER_ID);
      const copy = await documentAt(call, "kb/idea");
      const original = await documentAt(call, ".meridian/scratch/idea");
      expect(copy).toBeDefined();
      expect(original).toBeDefined();
      expect(copy).not.toBe(original);
    });

    it("plans a rewrite against the text it read, keeping a writer's edit made after the model's read", async () => {
      const { bash, call, runtime, text } = await start("Kael drew.");
      await call("read", { path: CHAPTER });
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CHAPTER_ID,
        markdown: "Kael drew.\n\nWriter added this.",
        origin: { type: "user", actorUserId: USER_ID },
        threadId: THREAD.threadId,
      });
      const result = await bash(`sed -i 's/drew/sheathed/' '${CHAPTER}'`);
      expect(result.exitCode).toBe(0);
      const after = await text(CHAPTER);
      expect(after).toContain("Kael sheathed.");
      expect(after.match(/Writer added this\./g)).toHaveLength(1);
    });

    it("plans a later write against the text bash showed, keeping a writer's edit made since", async () => {
      const { bash, call, runtime, text } = await start("Kael drew.");
      expect((await bash(`cat '${CHAPTER}'`)).stdout).toContain("Kael drew.");
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CHAPTER_ID,
        markdown: "Kael drew.\n\nWriter added this.",
        origin: { type: "user", actorUserId: USER_ID },
        threadId: THREAD.threadId,
      });
      const written = await call("write", { path: CHAPTER, content: "Kael sheathed." });
      expect(written.isError).toBeFalsy();
      const after = await text(CHAPTER);
      expect(after).toContain("Kael sheathed.");
      expect(after).toContain("Writer added this.");
    });

    it("keeps the source of a copy whose destination failed to save", async () => {
      const { bash, text } = await start("Kael drew.");
      const result = await bash(`cp '${CHAPTER}' 'kb/f#part' && rm '${CHAPTER}'`);
      expect(result.exitCode).toBe(0);
      expect(result.files).toEqual([
        { change: "created", path: "kb/f#part", failed: expect.any(String) },
        { change: "deleted", path: CHAPTER, failed: "not deleted, as an earlier change failed" },
      ]);
      expect(await text(CHAPTER)).toContain("Kael drew.");
    });

    it("refuses writes for a read-only agent inside the command", async () => {
      const { bash, text } = await start("Kael drew.", "read");
      const result = await bash(`wc -w '${CHAPTER}' && echo more >> '${CHAPTER}' && echo after`);
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout).toBe("2 manuscript/Chapter 1\n");
      expect(result.stderr).toBe("bash: manuscript/Chapter 1: Permission denied\n");
      expect(result.files).toEqual([]);
      expect(await text(CHAPTER)).not.toContain("more");
    });
  });
}
