import { newDraftId } from "@meridian/contracts";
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
    });

    let nextPosition = 1;
    let lastTurnId: TurnId | null = null;

    async function appendTurn(input: {
      role: "user" | "assistant" | "compaction" | "system";
      metadata?: Record<string, unknown> | null;
      blocks?: Array<{
        blockType: "text" | "reasoning" | "tool_use" | "tool_result";
        modelText?: string | null;
        textContent?: string | null;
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
        metadata: input.metadata ?? null,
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
            textContent: block.textContent ?? null,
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
      const ownerDraft = newDraftId();
      await db.insert(schema.drafts).values({
        id: ownerDraft,
        projectId: PROJECT_ID,
        createdBy: USER_ID,
      });
      await db.insert(schema.threads).values({
        draftId: ownerDraft,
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

      // Assistant cutoff after compaction: compaction is [3], so [4] user + [5] assistant
      const atAssistant = await renderer.renderSeed({
        owner,
        cutoffTurn: a2,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(atAssistant.modelText).toContain(
        "Handed off from c14 at turn 5 (5 turns, 1 compaction).",
      );
      expect(atAssistant.modelText).toContain("[4] user\nTighten chapter 4 pacing.");
      expect(atAssistant.modelText).toContain("[5] assistant\nCut the bridge scene.");
      expect(atAssistant.modelText).toContain(
        '- Latest compaction summary: thread_history({"ref":"c14","expand":3})\n- Earlier turns: thread_history({"ref":"c14","before":4})',
      );
      expect(atAssistant.modelText).not.toContain("unanswered writer request");

      // User cutoff at turn 4 (immediately after compaction [3]): includes [4] user + unanswered writer note
      const atUser = await renderer.renderSeed({
        owner,
        cutoffTurn: u2,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(atUser.modelText).toContain("Handed off from c14 at turn 4 (4 turns, 1 compaction).");
      expect(atUser.modelText).toContain("[4] user\nTighten chapter 4 pacing.");
      expect(atUser.modelText).toContain(
        "The final message at turn 4 is an unanswered writer request — respond to it directly.",
      );
      expect(atUser.modelText).toContain(
        '- Earlier turns: thread_history({"ref":"c14","before":4})',
      );
    });

    it("renders tool-only turns, includes only the last writer message and final assistant message whole, and omits history hints when unreadable", async () => {
      const a1 = await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "tool_use",
            content: {
              toolCallId: "tc1",
              toolName: "edit",
              input: { path: "ch1.md", oldText: "a", newText: "b" },
            },
          },
          {
            blockType: "tool_result",
            content: { toolCallId: "tc1", toolName: "edit", result: { ok: true } },
          },
        ],
      });
      const longUserPrompt = `${"north south east west horizon ".repeat(300)}END_OF_USER_PROMPT`;
      const longFinalReply = `${"one two three four five six seven eight ".repeat(1100)}END_OF_LONG_REPLY`;
      const a2 = await appendTurn({
        role: "assistant",
        blocks: [
          { blockType: "text", modelText: longFinalReply, content: { text: longFinalReply } },
        ],
      });
      await appendTurn({
        role: "user",
        blocks: [
          { blockType: "text", modelText: longUserPrompt, content: { text: longUserPrompt } },
        ],
      });
      // Earlier assistant turn of the same reply (should be omitted from seed)
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "EARLIER_ASSISTANT_TURN_TEXT",
            content: { text: "EARLIER_ASSISTANT_TURN_TEXT" },
          },
        ],
      });
      // Final assistant turn with thinking, intermediary text before/between tool calls, and long final reply
      const a5 = await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "reasoning",
            textContent: "HIDDEN_THINKING_TEXT",
            content: { text: "HIDDEN_THINKING_TEXT" },
          },
          {
            blockType: "text",
            modelText: "INTERMEDIARY_BEFORE_TOOL",
            content: { text: "INTERMEDIARY_BEFORE_TOOL" },
          },
          {
            blockType: "tool_use",
            content: { toolCallId: "tc2", toolName: "edit", args: { path: "ch4.md" } },
          },
          {
            blockType: "tool_result",
            content: { toolCallId: "tc2", toolName: "edit", result: { ok: true } },
          },
          {
            blockType: "text",
            modelText: "INTERMEDIARY_BETWEEN_TOOLS",
            content: { text: "INTERMEDIARY_BETWEEN_TOOLS" },
          },
          {
            blockType: "tool_use",
            content: { toolCallId: "tc3", toolName: "write", args: { path: "ch5.md" } },
          },
          {
            blockType: "tool_result",
            content: { toolCallId: "tc3", toolName: "write", result: { ok: true } },
          },
          { blockType: "text", modelText: longFinalReply, content: { text: longFinalReply } },
        ],
      });
      // Entry 4: user
      await appendTurn({
        role: "user",
        blocks: [
          {
            blockType: "text",
            modelText: "Apply trailing patch.",
            content: { text: "Apply trailing patch." },
          },
        ],
      });
      // Entry 5: assistant turn whose last message block is followed by a trailing tool call
      const a6 = await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "EARLIER_BEFORE_TRAILING_TOOL",
            content: { text: "EARLIER_BEFORE_TRAILING_TOOL" },
          },
          {
            blockType: "tool_use",
            content: { toolCallId: "tc4", toolName: "edit", args: { path: "ch6.md" } },
          },
          {
            blockType: "tool_result",
            content: { toolCallId: "tc4", toolName: "edit", result: { ok: true } },
          },
          {
            blockType: "text",
            modelText: "LAST_MESSAGE_BEFORE_TRAILING_TOOL",
            content: { text: "LAST_MESSAGE_BEFORE_TRAILING_TOOL" },
          },
          {
            blockType: "tool_use",
            content: { toolCallId: "tc5", toolName: "write", args: { path: "ch7.md" } },
          },
          {
            blockType: "tool_result",
            content: { toolCallId: "tc5", toolName: "write", result: { ok: true } },
          },
        ],
      });
      // Entry 6: run-starting child completion notification
      await appendTurn({
        role: "system",
        metadata: {
          kind: "subagent_update",
          handle: "p2",
          outcome: "succeeded",
          execution: null,
          childThreadId: OWNER_THREAD_ID,
          agentName: "editor",
        },
        blocks: [
          {
            blockType: "text",
            modelText: "Subagent p2 finished continuity check.",
            content: { text: "Subagent p2 finished continuity check." },
          },
        ],
      });
      // Entry 7: assistant reply to child completion
      const a7 = await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "Folded p2's continuity notes into chapter 7.",
            content: { text: "Folded p2's continuity notes into chapter 7." },
          },
        ],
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
        '[1] assistant\nTools: edit ch1.md (expand: thread_history({"ref":"c14","expand":1}))',
      );

      // Two consecutive assistant turns with no prior user turn merge into [1] assistant, showing last message whole + hidden tool call
      const consecutiveAssistant = await renderer.renderSeed({
        owner,
        cutoffTurn: a2,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(consecutiveAssistant.modelText).toContain("[1] assistant");
      expect(consecutiveAssistant.modelText).not.toContain("[2] assistant");
      expect(consecutiveAssistant.modelText).toContain("END_OF_LONG_REPLY");
      expect(consecutiveAssistant.modelText).toContain(
        'Hidden: 1 tool call (expand: thread_history({"ref":"c14","expand":1}))',
      );
      expect(consecutiveAssistant.modelText).not.toMatch(/\[\+[\d,]+ tokens/);
      expect(consecutiveAssistant.modelText).not.toContain("Earlier turns:");

      // Multi-turn reply: [2] user whole + merged [3] assistant's last message whole, earlier turn + in-between messages hidden
      const multiTurnReply = await renderer.renderSeed({
        owner,
        cutoffTurn: a5,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(multiTurnReply.modelText).toContain("[2] user");
      expect(multiTurnReply.modelText).toContain("END_OF_USER_PROMPT");
      expect(multiTurnReply.modelText).toContain("[3] assistant");
      expect(multiTurnReply.modelText).not.toContain("[4] assistant");
      expect(multiTurnReply.modelText).not.toContain("EARLIER_ASSISTANT_TURN_TEXT");
      expect(multiTurnReply.modelText).toContain("END_OF_LONG_REPLY");
      expect(multiTurnReply.modelText).not.toContain("HIDDEN_THINKING_TEXT");
      expect(multiTurnReply.modelText).not.toContain("INTERMEDIARY_BEFORE_TOOL");
      expect(multiTurnReply.modelText).not.toContain("INTERMEDIARY_BETWEEN_TOOLS");
      expect(multiTurnReply.modelText).toContain(
        'Hidden: 3 earlier messages, 2 tool calls, thinking (expand: thread_history({"ref":"c14","expand":3}))',
      );
      expect(multiTurnReply.modelText).not.toMatch(/\[\+[\d,]+ tokens/);
      expect(multiTurnReply.modelText).toContain(
        '- Earlier turns: thread_history({"ref":"c14","before":2})',
      );

      // historyReadable = false (tools excludes thread_history): omits nav block and expand hints
      const unreadableToolOnly = await renderer.renderSeed({
        owner,
        cutoffTurn: a1,
        destinationBinding: bindingWithTools(["read"]),
        inheritedBake: null,
      });
      expect(unreadableToolOnly.modelText).toContain("[1] assistant\nTools: edit ch1.md");
      expect(unreadableToolOnly.modelText).not.toContain("To read more of");
      expect(unreadableToolOnly.modelText).not.toContain("thread_history(");

      const unreadableMultiTurn = await renderer.renderSeed({
        owner,
        cutoffTurn: a5,
        destinationBinding: bindingWithTools(["read"]),
        inheritedBake: null,
      });
      expect(unreadableMultiTurn.modelText).toContain(
        "Hidden: 3 earlier messages, 2 tool calls, thinking",
      );
      expect(unreadableMultiTurn.modelText).not.toContain("(expand:");
      expect(unreadableMultiTurn.modelText).not.toContain("thread_history(");

      // Cutoff assistant turn with trailing tool call after its last message block still shows that last message
      const trailingToolTurn = await renderer.renderSeed({
        owner,
        cutoffTurn: a6,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(trailingToolTurn.modelText).toContain("[4] user");
      expect(trailingToolTurn.modelText).toContain("[5] assistant");
      expect(trailingToolTurn.modelText).toContain("LAST_MESSAGE_BEFORE_TRAILING_TOOL");
      expect(trailingToolTurn.modelText).not.toContain("EARLIER_BEFORE_TRAILING_TOOL");
      expect(trailingToolTurn.modelText).toContain(
        'Hidden: 1 earlier message, 2 tool calls (expand: thread_history({"ref":"c14","expand":5}))',
      );
      expect(trailingToolTurn.modelText).not.toContain("Tools: edit, write");

      // Cutoff assistant turn after a run-starting system notification pairs [6] system + [7] assistant
      const afterSystemNotif = await renderer.renderSeed({
        owner,
        cutoffTurn: a7,
        destinationBinding: bindingWithTools(),
        inheritedBake: null,
      });
      expect(afterSystemNotif.modelText).toContain(
        "[6] system: child p2 finished (succeeded)\nSubagent p2 finished continuity check.",
      );
      expect(afterSystemNotif.modelText).toContain(
        "[7] assistant\nFolded p2's continuity notes into chapter 7.",
      );
      expect(afterSystemNotif.modelText).toContain(
        '- Earlier turns: thread_history({"ref":"c14","before":6})',
      );
    });
  });
}
