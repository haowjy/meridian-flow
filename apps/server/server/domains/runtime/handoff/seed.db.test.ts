import type { ProjectId, ThreadId, TurnId, UserId } from "@meridian/contracts/runtime";
import type { Turn } from "@meridian/contracts/threads";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentRevisionBinding } from "../../packages/index.js";
import type { ToolRegistration } from "../tools/types.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

const USER_ID = "00000000-0000-4000-8000-0000000008b1" as UserId;
const PROJECT_ID = "00000000-0000-4000-8000-0000000008b2" as ProjectId;
const OWNER_THREAD_ID = "00000000-0000-4000-8000-0000000008b3" as ThreadId;

function bindingWithTools(tools?: string[]): AgentRevisionBinding {
  return {
    revision: null,
    configuration: {
      skills: { load: [], available: [] },
      namedTargets: [],
      agents: {},
      model: "deepseek-flash",
      permission: "edit",
      ...(tools ? { tools } : {}),
    },
    invocationOverlay: null,
    invokedSkills: {},
  };
}

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("handoff seed renderer (postgres)", () => {});
} else {
  describe("handoff seed renderer (postgres)", async () => {
    const { createDb } = await import("@meridian/database");
    const schema = await import("@meridian/database/schema");
    const { eq } = await import("drizzle-orm");
    const { assertThrowawayDatabaseForRunDbTests, conformanceUserValues } = await import(
      "@meridian/database/__test-support__/db-fixtures"
    );
    const { deleteDrizzleRows } = await import("../../../test-support/drizzle-reset.js");
    const { createDrizzleRepositoriesForTest } = await import(
      "../../../test-support/thread-repositories.js"
    );
    const { editDocumentText, writeDocumentText } = await import("../tools/document-text.js");
    const { createHandoffSeedRenderer } = await import("./seed.js");

    assertThrowawayDatabaseForRunDbTests(DATABASE_URL);
    const db = createDb(DATABASE_URL, { max: 4 });
    const repos = createDrizzleRepositoriesForTest(db);

    const stubRegistrations = new Map<string, ToolRegistration>([
      [
        "edit",
        {
          source: "core",
          definition: { type: "function", name: "edit", description: "edit", inputSchema: {} },
          documentText: editDocumentText,
          documentCommand: true,
        } as unknown as ToolRegistration,
      ],
      [
        "write",
        {
          source: "core",
          definition: { type: "function", name: "write", description: "write", inputSchema: {} },
          documentText: writeDocumentText,
          documentCommand: true,
        } as unknown as ToolRegistration,
      ],
    ]);
    const registry = {
      getRegistration: (name: string) => stubRegistrations.get(name),
    } as Parameters<typeof createHandoffSeedRenderer>[0]["registry"];

    const renderer = createHandoffSeedRenderer({
      repos,
      registry,
      tokenizerFor: () => "o200k",
    });

    let nextPosition = 1;
    let lastTurnId: TurnId | null = null;

    async function appendTurn(input: {
      role: "user" | "assistant" | "compaction";
      blocks?: Array<{
        blockType: "text" | "tool_use" | "tool_result";
        modelText?: string | null;
        content: Record<string, unknown>;
      }>;
    }): Promise<Turn> {
      const id = crypto.randomUUID() as TurnId;
      const position = nextPosition++;
      const origin =
        input.role === "user" ? "writer" : input.role === "assistant" ? "assistant" : "system";
      await db.insert(schema.turns).values({
        id,
        threadId: OWNER_THREAD_ID,
        parentTurnId: lastTurnId,
        position,
        role: input.role,
        origin,
        status: "complete",
        compactionModel: input.role === "compaction" ? "deepseek-flash" : null,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalCostUsd: "0",
        responseCount: 0,
      } as never);
      if (input.blocks?.length) {
        await db.insert(schema.turnBlocks).values(
          input.blocks.map((block, sequence) => ({
            id: crypto.randomUUID(),
            turnId: id,
            blockType: block.blockType,
            sequence,
            modelText: block.modelText ?? null,
            content: block.content,
          })) as never,
        );
      }
      lastTurnId = id;
      await db
        .update(schema.threads)
        .set({ activeLeafTurnId: id })
        .where(eq(schema.threads.id, OWNER_THREAD_ID));
      const turn = await repos.turns.findById(id);
      if (!turn) throw new Error(`Missing turn ${id}`);
      return turn;
    }

    async function requireOwner() {
      const thread = await repos.threads.findById(OWNER_THREAD_ID);
      if (!thread) throw new Error("Missing owner thread");
      return thread;
    }

    beforeEach(async () => {
      await deleteDrizzleRows(db, [
        schema.turnBlocks,
        schema.turns,
        schema.threads,
        schema.projects,
        schema.users,
      ]);
      nextPosition = 1;
      lastTurnId = null;

      await db.insert(schema.users).values(conformanceUserValues(USER_ID, "seed-test"));
      await db.insert(schema.projects).values({
        id: PROJECT_ID,
        userId: USER_ID,
        name: "Seed Test Space",
      });
      await db.insert(schema.threads).values({
        id: OWNER_THREAD_ID,
        projectId: PROJECT_ID,
        rootThreadId: OWNER_THREAD_ID,
        createdByUserId: USER_ID,
        ref: "c14",
        title: "Act 2 Pacing",
      });
    });

    afterAll(async () => {
      await db.$client.end();
    });

    it("renders paired exchange, compaction count, Earlier turns, and unanswered writer note", async () => {
      const u1 = await appendTurn({
        role: "user",
        blocks: [
          { blockType: "text", modelText: "Outline Act 2.", content: { text: "Outline Act 2." } },
        ],
      });
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "Here is the Act 2 beat sheet.",
            content: { text: "Here is the Act 2 beat sheet." },
          },
        ],
      });
      await appendTurn({
        role: "compaction",
        blocks: [
          {
            blockType: "text",
            modelText: "Summary of Act 2 outline.",
            content: { text: "Summary of Act 2 outline." },
          },
        ],
      });
      const u2 = await appendTurn({
        role: "user",
        blocks: [
          {
            blockType: "text",
            modelText: "Tighten chapter 4 pacing.",
            content: { text: "Tighten chapter 4 pacing." },
          },
        ],
      });
      const a2 = await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "Cut the bridge scene.",
            content: { text: "Cut the bridge scene." },
          },
        ],
      });

      const owner = await requireOwner();

      // Turn 1 cutoff: omits Earlier turns, includes unanswered writer note
      const atTurn1 = await renderer.renderSeed({
        owner,
        cutoffTurn: u1,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(atTurn1.modelText).toContain(
        '<prior-session-context source="c14" title="Act 2 Pacing">',
      );
      expect(atTurn1.modelText).toContain("Handed off from c14 at turn 1 (1 turn).");
      expect(atTurn1.modelText).toContain("[1] user\nOutline Act 2.");
      expect(atTurn1.modelText).toContain(
        "The final message at turn 1 is an unanswered writer request — respond to it directly.",
      );
      expect(atTurn1.modelText).not.toContain("Earlier turns:");

      // Assistant cutoff after compaction: pairs [3] user + [4] assistant, includes compaction count and Earlier turns
      const atAssistant = await renderer.renderSeed({
        owner,
        cutoffTurn: a2,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(atAssistant.modelText).toContain(
        "Handed off from c14 at turn 4 (4 turns, 1 compaction).",
      );
      expect(atAssistant.modelText).toContain("[3] user\nTighten chapter 4 pacing.");
      expect(atAssistant.modelText).toContain("[4] assistant\nCut the bridge scene.");
      expect(atAssistant.modelText).toContain(
        '- Earlier turns: thread_history({"ref":"c14","before":3})',
      );
      expect(atAssistant.modelText).not.toContain("unanswered writer request");

      // User cutoff at turn 3: pairs [2] assistant + [3] user, appends unanswered writer note
      const atUser = await renderer.renderSeed({
        owner,
        cutoffTurn: u2,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(atUser.modelText).toContain("Handed off from c14 at turn 3 (3 turns, 1 compaction).");
      expect(atUser.modelText).toContain("[2] assistant\nHere is the Act 2 beat sheet.");
      expect(atUser.modelText).toContain("[3] user\nTighten chapter 4 pacing.");
      expect(atUser.modelText).toContain(
        "The final message at turn 3 is an unanswered writer request — respond to it directly.",
      );
      expect(atUser.modelText).toContain(
        '- Earlier turns: thread_history({"ref":"c14","before":2})',
      );
    });

    it("renders tool-only turns, budgets cutoff as focus and earlier turn as preview, and omits history hints when unreadable", async () => {
      const a1 = await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "tool_use",
            content: { toolCallId: "tc1", toolName: "edit", args: { path: "ch1.md" } },
          },
          {
            blockType: "tool_result",
            content: { toolCallId: "tc1", toolName: "edit", result: { ok: true } },
          },
        ],
      });
      const mediumBody = `${"alpha beta gamma delta epsilon ".repeat(300)}END_OF_MEDIUM_REPLY`;
      const a2 = await appendTurn({
        role: "assistant",
        blocks: [{ blockType: "text", modelText: mediumBody, content: { text: mediumBody } }],
      });
      const longUserPrompt = `${"north south east west horizon ".repeat(200)}END_OF_USER_PROMPT`;
      await appendTurn({
        role: "user",
        blocks: [
          { blockType: "text", modelText: longUserPrompt, content: { text: longUserPrompt } },
        ],
      });
      const longPlanReply = `${"chapter beat tension pacing reveal ".repeat(350)}END_OF_PLAN_REPLY`;
      const a4 = await appendTurn({
        role: "assistant",
        blocks: [{ blockType: "text", modelText: longPlanReply, content: { text: longPlanReply } }],
      });
      const hugeReply = `${"one two three four five six seven eight ".repeat(1100)}END_OF_HUGE_REPLY`;
      const a5 = await appendTurn({
        role: "assistant",
        blocks: [{ blockType: "text", modelText: hugeReply, content: { text: hugeReply } }],
      });

      const owner = await requireOwner();

      // Tool-only turn with historyReadable: includes expand hint
      const toolOnly = await renderer.renderSeed({
        owner,
        cutoffTurn: a1,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(toolOnly.modelText).toContain(
        '[1] assistant\nTools: edit (expand: thread_history({"ref":"c14","expand":1}))',
      );

      // Two consecutive assistant turns: does not pair [1] with [2], keeps [2] whole under focus budget
      const consecutiveAssistant = await renderer.renderSeed({
        owner,
        cutoffTurn: a2,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(consecutiveAssistant.modelText).not.toContain("[1] assistant");
      expect(consecutiveAssistant.modelText).toContain("[2] assistant");
      expect(consecutiveAssistant.modelText).toContain("END_OF_MEDIUM_REPLY");
      expect(consecutiveAssistant.modelText).not.toMatch(/\[\+[\d,]+ tokens:/);
      expect(consecutiveAssistant.modelText).toContain(
        '- Earlier turns: thread_history({"ref":"c14","before":2})',
      );

      // Paired exchange: earlier turn [3] is previewed with around hint, long final reply [4] comes through whole
      const pairedLongReply = await renderer.renderSeed({
        owner,
        cutoffTurn: a4,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(pairedLongReply.modelText).toContain("[3] user");
      expect(pairedLongReply.modelText).not.toContain("END_OF_USER_PROMPT");
      expect(pairedLongReply.modelText).toMatch(
        /\[\+[\d,]+ tokens: thread_history\(\{"ref":"c14","around":3\}\)\]/,
      );
      expect(pairedLongReply.modelText).toContain("[4] assistant");
      expect(pairedLongReply.modelText).toContain("END_OF_PLAN_REPLY");
      expect(pairedLongReply.modelText).not.toContain('"expand":"4.');

      // Focus turn exceeding page budget truncates with item expand hint ("5.1")
      const truncatedFocus = await renderer.renderSeed({
        owner,
        cutoffTurn: a5,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(truncatedFocus.modelText).toContain("[5] assistant");
      expect(truncatedFocus.modelText).not.toContain("END_OF_HUGE_REPLY");
      expect(truncatedFocus.modelText).toMatch(
        /\[\+[\d,]+ tokens: thread_history\(\{"ref":"c14","expand":"5\.1"\}\)\]/,
      );

      // historyReadable = false (tools excludes thread_history): omits nav block and all thread_history hints
      const unreadable = await renderer.renderSeed({
        owner,
        cutoffTurn: a5,
        destinationBinding: bindingWithTools(["read"]),
        inheritedBake: null,
      });
      expect(unreadable.modelText).not.toContain("To read more of");
      expect(unreadable.modelText).not.toContain("thread_history(");
      expect(unreadable.modelText).toMatch(/\[\+[\d,]+ tokens truncated\]/);
    });
  });
}
