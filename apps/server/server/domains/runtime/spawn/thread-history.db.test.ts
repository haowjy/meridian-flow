import { newDraftId } from "@meridian/contracts";
import type { ProjectId, ThreadId, TurnId, UserId } from "@meridian/contracts/runtime";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { ToolRegistration } from "../tools/types.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

const USER_ID = "00000000-0000-4000-8000-0000000007a1" as UserId;
const PROJECT_ID = "00000000-0000-4000-8000-0000000007a2" as ProjectId;
const OWNER_THREAD_ID = "00000000-0000-4000-8000-0000000007a3" as ThreadId;
const CHILD_THREAD_ID = "00000000-0000-4000-8000-0000000007a4" as ThreadId;

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("thread_history (postgres)", () => {});
} else {
  describe("thread_history (postgres)", async () => {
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
    const { editDocumentText, readDocumentText, writeDocumentText } = await import(
      "../tools/document-text.js"
    );
    const { renderHistoryResult } = await import("./history-result.js");
    const { readConversationExcerpt, readThreadHistory } = await import("./thread-history.js");

    assertThrowawayDatabaseForRunDbTests(DATABASE_URL);
    const db = createDb(DATABASE_URL, { max: 4 });
    const repos = createDrizzleRepositoriesForTest(db);

    const stubRegistrations = new Map<string, ToolRegistration>([
      [
        "read",
        {
          source: "core",
          definition: { type: "function", name: "read", description: "read", inputSchema: {} },
          documentText: readDocumentText,
        } as unknown as ToolRegistration,
      ],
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
    } as Parameters<typeof readThreadHistory>[0]["registry"];

    let nextPosition = 1;
    let lastTurnId: TurnId | null = null;

    async function appendTurn(input: {
      threadId?: ThreadId;
      parentTurnId?: TurnId | null;
      position?: number;
      role: "user" | "assistant" | "compaction" | "system";
      origin?: "writer" | "assistant" | "system";
      status?: "complete" | "streaming";
      promptBakeId?: string | null;
      metadata?: Record<string, unknown> | null;
      blocks?: Array<{
        blockType: "text" | "reasoning" | "tool_use" | "tool_result" | "custom";
        modelText?: string | null;
        content: Record<string, unknown>;
      }>;
    }): Promise<TurnId> {
      const id = crypto.randomUUID() as TurnId;
      const threadId = input.threadId ?? OWNER_THREAD_ID;
      const parentTurnId = input.parentTurnId !== undefined ? input.parentTurnId : lastTurnId;
      const position = input.position ?? nextPosition++;
      const origin =
        input.origin ??
        (input.role === "user" ? "writer" : input.role === "assistant" ? "assistant" : "system");
      await db.insert(schema.turns).values({
        id,
        threadId,
        parentTurnId,
        position,
        role: input.role,
        origin,
        status: input.status ?? "complete",
        promptBakeId: input.promptBakeId ?? null,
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
            content: block.content,
          })) as never,
        );
      }
      if (threadId === OWNER_THREAD_ID && input.parentTurnId === undefined) {
        lastTurnId = id;
        await db
          .update(schema.threads)
          .set({ activeLeafTurnId: id })
          .where(eq(schema.threads.id, OWNER_THREAD_ID));
      }
      return id;
    }

    async function requireThread(id: ThreadId) {
      const thread = await repos.threads.findByIdIncludingDeleted(id);
      if (!thread) throw new Error(`Missing test thread ${id}`);
      return thread;
    }

    beforeEach(async () => {
      nextPosition = 1;
      lastTurnId = null;
      await deleteDrizzleRows(db, [schema.users]);
      await db.insert(schema.users).values(conformanceUserValues(USER_ID, "thread-history-test"));
      await db.insert(schema.projects).values({
        id: PROJECT_ID,
        userId: USER_ID,
        name: "Thread History Test",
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
        rootThreadId: OWNER_THREAD_ID,
        projectId: PROJECT_ID,
        createdByUserId: USER_ID,
        ref: "c1",
        title: "Act 2 Pacing",
      });
    });

    afterAll(() => db.close());

    it("walks continuously across compactions, clamps out-of-range ordinals, and resolves system_prompt via bakeAt", async () => {
      const initialBake = await repos.promptBakes.create({
        ownerThreadId: OWNER_THREAD_ID,
        staticSystemPrompt: "INITIAL_SYSTEM_PROMPT",
        bakedSkillSlugs: [],
        bakedConnections: [],
        bakedTools: [],
        contentHash: "initial-bake",
      });
      const compactedBake = await repos.promptBakes.create({
        ownerThreadId: OWNER_THREAD_ID,
        staticSystemPrompt: "COMPACTED_SYSTEM_PROMPT",
        bakedSkillSlugs: [],
        bakedConnections: [],
        bakedTools: [],
        contentHash: "compacted-bake",
      });
      await db
        .update(schema.threads)
        .set({ initialPromptBakeId: initialBake.id })
        .where(eq(schema.threads.id, OWNER_THREAD_ID));

      for (let i = 1; i <= 2; i += 1) {
        await appendTurn({
          role: "user",
          blocks: [
            { blockType: "text", modelText: `User turn ${i}`, content: { text: `User turn ${i}` } },
          ],
        });
        await appendTurn({
          role: "assistant",
          blocks: [
            {
              blockType: "text",
              modelText: `Assistant turn ${i}`,
              content: { text: `Assistant turn ${i}` },
            },
          ],
        });
      }
      const longCompactionSummary = [
        "Earlier turns settled the harbor chase.",
        ...Array.from(
          { length: 70 },
          (_, idx) =>
            `Section ${idx + 1}: Kael met Mira at the salt dock, agreed on the ferry schedule, and logged the harbour ledger discrepancy for chapter revision.`,
        ),
        "TAIL_MARKER_SECTION_FINAL: harbor ferry departs at dawn.",
      ].join("\n");
      await appendTurn({
        role: "compaction",
        promptBakeId: compactedBake.id,
        metadata: { kind: "compaction" },
        blocks: [
          {
            blockType: "text",
            modelText: longCompactionSummary,
            content: { text: longCompactionSummary },
          },
        ],
      });
      for (let i = 3; i <= 4; i += 1) {
        await appendTurn({
          role: "user",
          blocks: [
            { blockType: "text", modelText: `User turn ${i}`, content: { text: `User turn ${i}` } },
          ],
        });
        await appendTurn({
          role: "assistant",
          blocks: [
            {
              blockType: "text",
              modelText: `Assistant turn ${i}`,
              content: { text: `Assistant turn ${i}` },
            },
          ],
        });
      }

      const caller = await requireThread(OWNER_THREAD_ID);

      // Default tail crosses compaction cleanly: compaction is numbered entry [5] printed whole, and later entries shift to 6..9
      const tail = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { limit: 9 },
        tokenizer: "o200k",
      });
      expect("output" in tail).toBe(true);
      if (!("output" in tail)) return;
      const renderedTail = renderHistoryResult(tail.output);
      expect(renderedTail).toContain("Conversation c1 · 9 turns · showing 1–9");
      expect(renderedTail).toContain("Compactions: [5]");
      expect(renderedTail).toContain(
        "[5] compaction summary\nEarlier turns settled the harbor chase.",
      );
      expect(renderedTail).toContain("TAIL_MARKER_SECTION_FINAL: harbor ferry departs at dawn.");
      expect(renderedTail).not.toMatch(/\[\+[\d,]+ tokens:/);
      expect(renderedTail).toContain("[4] assistant");
      expect(renderedTail).toContain("[6] user");

      // expand: 5 and around: 5 reach the compaction entry directly
      const expandedCompaction = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { ref: "c1", expand: 5 },
        tokenizer: "o200k",
      });
      expect("output" in expandedCompaction).toBe(true);
      if ("output" in expandedCompaction) {
        const renderedExpanded = renderHistoryResult(expandedCompaction.output);
        expect(renderedExpanded).toContain("Conversation c1 · turn 5 of 9");
        expect(renderedExpanded).toContain("[5] compaction summary");
        expect(renderedExpanded).toContain("Earlier turns settled the harbor chase.");
      }

      const aroundCompaction = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { ref: "c1", around: 5, limit: 3 },
        tokenizer: "o200k",
      });
      expect("output" in aroundCompaction && aroundCompaction.output.view === "page").toBe(true);
      if ("output" in aroundCompaction && aroundCompaction.output.view === "page") {
        expect(aroundCompaction.output.turns.map((t) => t.number)).toEqual([4, 5, 6]);
      }

      // Out-of-range from clamps to last page with header note
      const clamped = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { from: 99, limit: 2 },
        tokenizer: "o200k",
      });
      expect("output" in clamped).toBe(true);
      if (!("output" in clamped)) return;
      const renderedClamped = renderHistoryResult(clamped.output);
      expect(renderedClamped).toContain("requested turn 99 > 9; showing last turns");
      expect(renderedClamped).toContain("showing 8–9");

      // Out-of-range expand clamps to the last entry with the same clamp note style
      const clampedExpand = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { expand: 99 },
        tokenizer: "o200k",
      });
      expect("output" in clampedExpand && clampedExpand.output.view === "turn").toBe(true);
      if ("output" in clampedExpand && clampedExpand.output.view === "turn") {
        const renderedExpandClamped = renderHistoryResult(clampedExpand.output);
        expect(renderedExpandClamped).toContain(
          "Conversation c1 · turn 9 of 9 (requested turn 99 > 9; showing turn 9)",
        );
        expect(renderedExpandClamped).toContain("[9] assistant");
      }

      // include: ["system_prompt"] uses bakeAt for the focus turn
      const beforeCompaction = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { around: 2, limit: 3, include: ["system_prompt"] },
        tokenizer: "o200k",
      });
      expect("output" in beforeCompaction).toBe(true);
      if ("output" in beforeCompaction) {
        expect(renderHistoryResult(beforeCompaction.output)).toContain("INITIAL_SYSTEM_PROMPT");
      }
      const afterCompaction = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { limit: 2, include: ["system_prompt"] },
        tokenizer: "o200k",
      });
      expect("output" in afterCompaction).toBe(true);
      if ("output" in afterCompaction) {
        expect(renderHistoryResult(afterCompaction.output)).toContain("COMPACTED_SYSTEM_PROMPT");
      }
    });

    it("filters user_only before windowing while keeping real 1-based ordinals", async () => {
      for (let i = 1; i <= 4; i += 1) {
        await appendTurn({
          role: "user",
          blocks: [
            {
              blockType: "text",
              modelText: `Writer msg ${i}`,
              content: { text: `Writer msg ${i}` },
            },
          ],
        });
        await appendTurn({
          role: "assistant",
          blocks: [{ blockType: "text", modelText: `Reply ${i}`, content: { text: `Reply ${i}` } }],
        });
      }
      const caller = await requireThread(OWNER_THREAD_ID);
      const res = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { user_only: true, limit: 3 },
        tokenizer: "o200k",
      });
      expect("output" in res).toBe(true);
      if (!("output" in res) || res.output.view !== "page") return;
      expect(res.output.turns.map((t) => t.number)).toEqual([3, 5, 7]);
      const text = renderHistoryResult(res.output);
      expect(text).toContain("user messages only");
      expect(text).toContain('Earlier: thread_history({"ref":"c1","user_only":true,"before":3})');
      expect(text).not.toContain("Later:");
    });

    it("merges consecutive assistant turns into one entry, shows only the last message block by default, and aligns expand N / N.K and search", async () => {
      // Informational turn before entry 1 attaches to entry 1's expand (never numbered, never on page)
      await appendTurn({
        role: "system",
        origin: "system",
        metadata: { kind: "system_update", section: "notices" },
        blocks: [
          {
            blockType: "text",
            modelText: "LEADING_NOTICE_BEFORE_ENTRY_1",
            content: { text: "LEADING_NOTICE_BEFORE_ENTRY_1" },
          },
        ],
      });
      // Entry 1: user
      await appendTurn({
        role: "user",
        blocks: [
          { blockType: "text", modelText: "Edit chapter 1", content: { text: "Edit chapter 1" } },
        ],
      });
      // Entry 2 (merged from two consecutive assistant turns with a system notice between them):
      // Turn 2a: reasoning (2.1), earlier message (2.2), read tool (2.3)
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "reasoning",
            modelText: "secret thinking",
            content: { text: "secret thinking" },
          },
          {
            blockType: "text",
            modelText: "Let me read chapter 1 first.",
            content: { text: "Let me read chapter 1 first." },
          },
          {
            blockType: "tool_use",
            content: { toolCallId: "tc-1", toolName: "read", input: { path: "ch1.md" } },
          },
          {
            blockType: "tool_result",
            content: {
              toolCallId: "tc-1",
              toolName: "read",
              content: [{ type: "text", text: "raw ch1 text" }],
              metadata: {
                documentRevisions: [{ documentId: "doc-1", uri: "ch1.md", revision: 1 }],
              },
            },
          },
        ],
      });
      // Intervening purely informational system turns (Work update, write-mode switch) do not split the AI entry
      await appendTurn({
        role: "system",
        origin: "system",
        metadata: { kind: "system_update", section: "work_context", binding: { kind: "none" } },
        blocks: [
          {
            blockType: "text",
            modelText: "INFO_WORK_UPDATE_HIDDEN",
            content: { text: "INFO_WORK_UPDATE_HIDDEN" },
          },
        ],
      });
      await appendTurn({
        role: "system",
        origin: "system",
        metadata: { kind: "write_mode_switch", mode: "draft" },
        blocks: [
          {
            blockType: "text",
            modelText: "Switched to draft mode",
            content: { text: "Switched to draft mode" },
          },
        ],
      });
      // Turn 2b: earlier message (2.4), failed edit tool (2.5), final message (2.6)
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "Found the mismatch; applying edit.",
            content: { text: "Found the mismatch; applying edit." },
          },
          {
            blockType: "tool_use",
            content: {
              toolCallId: "tc-2",
              toolName: "edit",
              input: { path: "ch1.md", oldText: "a", newText: "b" },
            },
          },
          {
            blockType: "tool_result",
            content: {
              toolCallId: "tc-2",
              toolName: "edit",
              isError: true,
              content: [{ type: "text", text: "match not found" }],
              result: { code: "not_found" },
            },
          },
          {
            blockType: "text",
            modelText: "Done checking chapter 1.",
            content: { text: "Done checking chapter 1." },
          },
        ],
      });
      // Entry 3: user
      await appendTurn({
        role: "user",
        blocks: [
          {
            blockType: "text",
            modelText: "Now apply the fixes.",
            content: { text: "Now apply the fixes." },
          },
        ],
      });
      // Entry 4: tool-only AI entry (no message at all -> shows Tools: line)
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "tool_use",
            content: {
              toolCallId: "tc-3",
              toolName: "edit",
              input: { path: "ch1.md", oldText: "x", newText: "y" },
            },
          },
          {
            blockType: "tool_result",
            content: {
              toolCallId: "tc-3",
              toolName: "edit",
              content: [{ type: "text", text: "ok" }],
            },
          },
          {
            blockType: "tool_use",
            content: {
              toolCallId: "tc-4",
              toolName: "write",
              input: { path: "ch2.md", content: "new chapter" },
            },
          },
          {
            blockType: "tool_result",
            content: {
              toolCallId: "tc-4",
              toolName: "write",
              content: [{ type: "text", text: "ok" }],
            },
          },
        ],
      });
      // Entry 5: user
      await appendTurn({
        role: "user",
        blocks: [
          {
            blockType: "text",
            modelText: "Patch chapter 2 too.",
            content: { text: "Patch chapter 2 too." },
          },
        ],
      });
      // Entry 6: AI entry with a trailing tool call after its last message block
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "First note before reading.",
            content: { text: "First note before reading." },
          },
          {
            blockType: "tool_use",
            content: { toolCallId: "tc-5", toolName: "read", input: { path: "ch2.md" } },
          },
          {
            blockType: "tool_result",
            content: {
              toolCallId: "tc-5",
              toolName: "read",
              content: [{ type: "text", text: "ok" }],
            },
          },
          {
            blockType: "text",
            modelText: "Applying final patch now.",
            content: { text: "Applying final patch now." },
          },
          {
            blockType: "tool_use",
            content: {
              toolCallId: "tc-6",
              toolName: "edit",
              input: { path: "ch2.md", oldText: "a", newText: "b" },
            },
          },
          {
            blockType: "tool_result",
            content: {
              toolCallId: "tc-6",
              toolName: "edit",
              content: [{ type: "text", text: "ok" }],
            },
          },
        ],
      });

      // Entry 7: run-starting child completion notification splits AI entries and gets its own ordinal
      await appendTurn({
        role: "system",
        origin: "system",
        metadata: {
          kind: "subagent_update",
          handle: "p1",
          outcome: "succeeded",
          execution: null,
          childThreadId: CHILD_THREAD_ID,
          agentName: "editor",
        },
        blocks: [
          {
            blockType: "text",
            modelText: "Subagent p1 completed chapter review.",
            content: { text: "Subagent p1 completed chapter review." },
          },
        ],
      });
      // Entry 8: assistant reply to child completion
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "Reviewed p1's report.",
            content: { text: "Reviewed p1's report." },
          },
        ],
      });
      // Entry 9: run-starting sourced system notification (e.g. background task / wake) splits AI entries
      await appendTurn({
        role: "system",
        origin: "system",
        metadata: { kind: "system_update", source: "bash_task" },
        blocks: [
          {
            blockType: "text",
            modelText: "Task bg_1 exited with status 0.",
            content: { text: "Task bg_1 exited with status 0." },
          },
        ],
      });
      // Entry 10: assistant reply to sourced system notification
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "Background build passed.",
            content: { text: "Background build passed." },
          },
        ],
      });

      const caller = await requireThread(OWNER_THREAD_ID);

      // Default view: 10 entries (work_context/write_mode_switch did not split entry 2; subagent_update & sourced system_update split into entries 7 and 9)
      const defaultRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { limit: 10 },
        tokenizer: "o200k",
      });
      expect("output" in defaultRes).toBe(true);
      if (!("output" in defaultRes)) return;
      const defaultText = renderHistoryResult(defaultRes.output);
      expect(defaultText).toContain("Conversation c1 · 10 turns · showing 1–10");
      expect(defaultText).not.toContain("LEADING_NOTICE_BEFORE_ENTRY_1");
      expect(defaultText).not.toContain("injected message");
      expect(defaultText).toContain("Done checking chapter 1.");
      expect(defaultText).not.toContain("INFO_WORK_UPDATE_HIDDEN");
      expect(defaultText).not.toContain("Switched to draft mode");
      expect(defaultText).not.toContain("secret thinking");
      expect(defaultText).not.toContain("Let me read chapter 1 first.");
      expect(defaultText).not.toContain("Found the mismatch; applying edit.");
      expect(defaultText).toContain(
        'Hidden: 2 earlier messages, 2 tool calls, thinking (expand: thread_history({"ref":"c1","expand":2}))',
      );
      expect(defaultText).toContain(
        'Tools: edit ch1.md · write ch2.md (expand: thread_history({"ref":"c1","expand":4}))',
      );
      expect(defaultText).not.toContain("new chapter");
      expect(defaultText).not.toContain("Hidden: 2 tool calls");
      expect(defaultText).toContain("Applying final patch now.");
      expect(defaultText).not.toContain("First note before reading.");
      expect(defaultText).toContain(
        'Hidden: 1 earlier message, 2 tool calls (expand: thread_history({"ref":"c1","expand":6}))',
      );
      expect(defaultText).not.toContain("Tools: read, edit");
      expect(defaultText).toContain(
        "[7] system: child p1 finished (succeeded)\nSubagent p1 completed chapter review.",
      );
      expect(defaultText).toContain("[8] assistant\nReviewed p1's report.");
      expect(defaultText).toContain("[9] system: bash_task\nTask bg_1 exited with status 0.");
      expect(defaultText).toContain("[10] assistant\nBackground build passed.");

      // user_only still returns only user-role entries (skipping system notifications) with real ordinals
      const userOnlyRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { user_only: true },
        tokenizer: "o200k",
      });
      expect("output" in userOnlyRes && userOnlyRes.output.view === "page").toBe(true);
      if ("output" in userOnlyRes && userOnlyRes.output.view === "page") {
        expect(userOnlyRes.output.turns.map((t) => t.number)).toEqual([1, 3, 5]);
      }

      // include: ["tools"] shows earlier messages and compact tools with continuous 2.K numbers across merged turns
      const toolsRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { include: ["tools"], limit: 10 },
        tokenizer: "o200k",
      });
      expect("output" in toolsRes).toBe(true);
      if (!("output" in toolsRes)) return;
      const toolsText = renderHistoryResult(toolsRes.output);
      expect(toolsText).toContain("Let me read chapter 1 first.");
      expect(toolsText).toContain("2.3 read");
      expect(toolsText).toContain("Found the mismatch; applying edit.");
      expect(toolsText).toContain("2.5 edit (failed)");
      expect(toolsText).toContain("Done checking chapter 1.");
      expect(toolsText).toContain(
        'Hidden: thinking (expand: thread_history({"ref":"c1","expand":2}))',
      );

      // expand: 1 starts directly at the user message (1.1); leading informational notices are omitted
      const expandEntry1 = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { expand: 1 },
        tokenizer: "o200k",
      });
      expect("output" in expandEntry1).toBe(true);
      if ("output" in expandEntry1) {
        const expand1Text = renderHistoryResult(expandEntry1.output);
        expect(expand1Text).not.toContain("LEADING_NOTICE_BEFORE_ENTRY_1");
        expect(expand1Text).toContain("1.1 Edit chapter 1");
      }

      // expand: 2 lists all items in order with 2.K numbers (informational system turns omitted)
      const expandTurnRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { expand: 2 },
        tokenizer: "o200k",
      });
      expect("output" in expandTurnRes).toBe(true);
      if (!("output" in expandTurnRes)) return;
      const expandTurnText = renderHistoryResult(expandTurnRes.output);
      expect(expandTurnText).toContain("2.1 thinking");
      expect(expandTurnText).toContain("2.2 Let me read chapter 1 first.");
      expect(expandTurnText).toContain("2.3 read");
      expect(expandTurnText).not.toContain("INFO_WORK_UPDATE_HIDDEN");
      expect(expandTurnText).not.toContain("Switched to draft mode");
      expect(expandTurnText).toContain("2.4 Found the mismatch; applying edit.");
      expect(expandTurnText).toContain("2.5 edit");
      expect(expandTurnText).toContain("2.6 Done checking chapter 1.");

      // expand: "2.2" opens the earlier message in full
      const expandMsgRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { expand: "2.2" },
        tokenizer: "o200k",
      });
      expect("output" in expandMsgRes).toBe(true);
      if (!("output" in expandMsgRes)) return;
      expect(renderHistoryResult(expandMsgRes.output)).toContain("2.2 message");
      expect(renderHistoryResult(expandMsgRes.output)).toContain("Let me read chapter 1 first.");

      // expand: "2.5" opens the exact failed edit item and emits documentRevisions
      const expandRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { expand: "2.5" },
        tokenizer: "o200k",
      });
      expect("output" in expandRes).toBe(true);
      if (!("output" in expandRes)) return;
      expect(renderHistoryResult(expandRes.output)).toContain("2.5 edit");
      expect(renderHistoryResult(expandRes.output)).toContain("match not found");
      expect(expandRes.metadata.documentRevisions.length).toBeGreaterThan(0);

      // Search aligns with merged entry projection: default matches only last message, not earlier messages from either constituent turn
      const defaultFirstTurnSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "Let me read chapter 1 first" },
        tokenizer: "o200k",
      });
      expect(
        "output" in defaultFirstTurnSearch &&
          defaultFirstTurnSearch.output.view === "search" &&
          defaultFirstTurnSearch.output.matches,
      ).toEqual([]);

      const toolsFirstTurnSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "Let me read chapter 1 first", include: ["tools"] },
        tokenizer: "o200k",
      });
      expect(
        "output" in toolsFirstTurnSearch &&
          toolsFirstTurnSearch.output.view === "search" &&
          toolsFirstTurnSearch.output.matches.map((m) => [m.number, m.itemIndex]),
      ).toEqual([[2, 2]]);
      if ("output" in toolsFirstTurnSearch && toolsFirstTurnSearch.output.view === "search") {
        const renderedItemHit = renderHistoryResult(toolsFirstTurnSearch.output);
        expect(renderedItemHit).toContain("[2] assistant (item 2.2):");
        expect(renderedItemHit).toContain('Open: thread_history({"ref":"c1","expand":"2.2"})');
      }

      const defaultInBetweenSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "mismatch" },
        tokenizer: "o200k",
      });
      expect(
        "output" in defaultInBetweenSearch &&
          defaultInBetweenSearch.output.view === "search" &&
          defaultInBetweenSearch.output.matches,
      ).toEqual([]);

      const toolsInBetweenSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "mismatch", include: ["tools"] },
        tokenizer: "o200k",
      });
      expect(
        "output" in toolsInBetweenSearch &&
          toolsInBetweenSearch.output.view === "search" &&
          toolsInBetweenSearch.output.matches.map((m) => m.number),
      ).toEqual([2]);

      const defaultFinalSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "Done checking chapter 1" },
        tokenizer: "o200k",
      });
      expect(
        "output" in defaultFinalSearch &&
          defaultFinalSearch.output.view === "search" &&
          defaultFinalSearch.output.matches.map((m) => m.number),
      ).toEqual([2]);

      const defaultTrailingToolMsgSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "Applying final patch now" },
        tokenizer: "o200k",
      });
      expect(
        "output" in defaultTrailingToolMsgSearch &&
          defaultTrailingToolMsgSearch.output.view === "search" &&
          defaultTrailingToolMsgSearch.output.matches.map((m) => m.number),
      ).toEqual([6]);

      const defaultEarlierInTrailingToolTurnSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "First note before reading" },
        tokenizer: "o200k",
      });
      expect(
        "output" in defaultEarlierInTrailingToolTurnSearch &&
          defaultEarlierInTrailingToolTurnSearch.output.view === "search" &&
          defaultEarlierInTrailingToolTurnSearch.output.matches,
      ).toEqual([]);

      // tools with no range scans the whole conversation (even beyond the 8-turn default window), paged by call count
      const wholeChatTools = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { tools: ["read", "write"] },
        tokenizer: "o200k",
      });
      expect("output" in wholeChatTools && wholeChatTools.output.view === "tools").toBe(true);
      if ("output" in wholeChatTools && wholeChatTools.output.view === "tools") {
        expect(wholeChatTools.output.windowStart).toBe(1);
        expect(wholeChatTools.output.windowEnd).toBe(10);
        expect(wholeChatTools.output.earlier).toBeUndefined();
        expect(wholeChatTools.output.later).toBeUndefined();
        expect(wholeChatTools.output.calls.map((c) => `${c.turn}.${c.index} ${c.tool}`)).toEqual([
          "2.3 read",
          "4.2 write",
          "6.2 read",
        ]);
      }

      // tools paged by call count (limit: 2) stops at clean turn boundaries with exact Later pointer
      const pagedTools = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { tools: ["*"], limit: 2 },
        tokenizer: "o200k",
      });
      expect("output" in pagedTools && pagedTools.output.view === "tools").toBe(true);
      if ("output" in pagedTools && pagedTools.output.view === "tools") {
        expect(pagedTools.output.calls.map((c) => `${c.turn}.${c.index} ${c.tool}`)).toEqual([
          "2.3 read",
          "2.5 edit",
        ]);
        expect(pagedTools.output.windowStart).toBe(1);
        expect(pagedTools.output.windowEnd).toBe(2);
        expect(pagedTools.output.later).toEqual({
          ref: "c1",
          tools: ["*"],
          limit: 2,
          from: 3,
        });
      }

      // tools parameter: filter by tool name within a range [from, before), ignoring user_only, never leaking document bodies
      const filteredToolsRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { from: 1, before: 5, tools: ["edit", "write"], user_only: true },
        tokenizer: "o200k",
      });
      expect("output" in filteredToolsRes && filteredToolsRes.output.view === "tools").toBe(true);
      if ("output" in filteredToolsRes && filteredToolsRes.output.view === "tools") {
        const renderedTools = renderHistoryResult(filteredToolsRes.output);
        expect(renderedTools).toContain("Tool calls in c1, turns 1–4");
        expect(renderedTools).toContain("2.5 edit ch1.md (failed: not_found)");
        expect(renderedTools).toContain("4.1 edit ch1.md");
        expect(renderedTools).toContain("4.2 write ch2.md");
        expect(renderedTools).not.toContain("2.3 read");
        expect(renderedTools).not.toContain("Done checking chapter 1.");
        expect(renderedTools).not.toContain("new chapter");
        expect(renderedTools).toContain(
          'Later: thread_history({"ref":"c1","tools":["edit","write"],"from":5})',
        );
      }

      // tools: ["*"] lists all tool calls in the window with real N.K numbering matching expand: "N.K"
      const allToolsRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { from: 1, before: 7, tools: ["*"] },
        tokenizer: "o200k",
      });
      expect("output" in allToolsRes && allToolsRes.output.view === "tools").toBe(true);
      if ("output" in allToolsRes && allToolsRes.output.view === "tools") {
        expect(allToolsRes.output.calls.map((c) => `${c.turn}.${c.index} ${c.tool}`)).toEqual([
          "2.3 read",
          "2.5 edit",
          "4.1 edit",
          "4.2 write",
          "6.2 read",
          "6.4 edit",
        ]);
        const expandListed = await readThreadHistory({
          repos,
          registry,
          caller,
          input: { expand: "4.2" },
          tokenizer: "o200k",
        });
        expect("output" in expandListed).toBe(true);
        if ("output" in expandListed) {
          expect(renderHistoryResult(expandListed.output)).toContain("4.2 write");
        }
      }

      // query + tools searches only matching tools' calls (not messages, not other tools, not document bodies)
      const queryToolsWrite = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "ch2.md", tools: ["write"] },
        tokenizer: "o200k",
      });
      expect(
        "output" in queryToolsWrite &&
          queryToolsWrite.output.view === "search" &&
          queryToolsWrite.output.matches.map((m) => [m.number, m.itemIndex]),
      ).toEqual([[4, 2]]);
      if ("output" in queryToolsWrite && queryToolsWrite.output.view === "search") {
        const renderedToolHit = renderHistoryResult(queryToolsWrite.output);
        expect(renderedToolHit).toContain("[4] assistant (item 4.2):");
        expect(renderedToolHit).toContain('Open: thread_history({"ref":"c1","expand":"4.2"})');
      }

      const queryToolsNoMsg = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "Done checking chapter 1", tools: ["*"] },
        tokenizer: "o200k",
      });
      expect(
        "output" in queryToolsNoMsg &&
          queryToolsNoMsg.output.view === "search" &&
          queryToolsNoMsg.output.matches,
      ).toEqual([]);

      const queryToolsNoBody = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "new chapter", tools: ["write"] },
        tokenizer: "o200k",
      });
      expect(
        "output" in queryToolsNoBody &&
          queryToolsNoBody.output.view === "search" &&
          queryToolsNoBody.output.matches,
      ).toEqual([]);
    });

    it("does not match @-ref document bodies or write/edit payloads in query search", async () => {
      // Turn 1: user message with @-reference occurrence whose read body has secret prose
      await appendTurn({
        role: "user",
        blocks: [
          {
            blockType: "text",
            modelText: "Review @ch1.md for Kael's backstory",
            content: { text: "Review @ch1.md for Kael's backstory" },
          },
          {
            blockType: "text",
            modelText: "SECRET_REF_PROSE_999",
            content: {
              type: "reference",
              kind: "document",
              documentId: "00000000-0000-4000-8000-0000000007d1",
              uri: "ch1.md",
              text: "@ch1.md",
              read: {
                revision: "1",
                result: { text: "SECRET_REF_PROSE_999" },
              },
            },
          },
        ],
      });
      // Turn 2: assistant writes secret body prose into ch1.md
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "tool_use",
            content: {
              toolCallId: "tc-w1",
              toolName: "write",
              input: { path: "ch1.md", content: "SECRET_WRITE_BODY_888" },
            },
          },
          {
            blockType: "tool_result",
            content: {
              toolCallId: "tc-w1",
              toolName: "write",
              content: [{ type: "text", text: "Wrote SECRET_WRITE_BODY_888" }],
              metadata: {
                documentRevisions: [{ documentId: "doc-1", uri: "ch1.md", revision: 2 }],
              },
            },
          },
          {
            blockType: "text",
            modelText: "Updated Kael's salt-marsh backstory.",
            content: { text: "Updated Kael's salt-marsh backstory." },
          },
        ],
      });

      const caller = await requireThread(OWNER_THREAD_ID);

      // Default search must NOT match @-ref body or write payload
      const refSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "SECRET_REF_PROSE_999" },
        tokenizer: "o200k",
      });
      expect(
        "output" in refSearch && refSearch.output.view === "search" && refSearch.output.matches,
      ).toEqual([]);

      const writeDefaultSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "SECRET_WRITE_BODY_888" },
        tokenizer: "o200k",
      });
      expect(
        "output" in writeDefaultSearch &&
          writeDefaultSearch.output.view === "search" &&
          writeDefaultSearch.output.matches,
      ).toEqual([]);

      // include: ["tools"] search must STILL NOT match write document body, but DOES match path
      const writeToolsSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "SECRET_WRITE_BODY_888", include: ["tools"] },
        tokenizer: "o200k",
      });
      expect(
        "output" in writeToolsSearch &&
          writeToolsSearch.output.view === "search" &&
          writeToolsSearch.output.matches,
      ).toEqual([]);

      const pathToolsSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "ch1.md", include: ["tools"] },
        tokenizer: "o200k",
      });
      expect("output" in pathToolsSearch && pathToolsSearch.output.view === "search").toBe(true);
      if ("output" in pathToolsSearch && pathToolsSearch.output.view === "search") {
        expect(pathToolsSearch.output.matches.map((m) => m.number)).toContain(2);
      }

      // Real message match works and renders [N] + Open: around
      const kaelSearch = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { query: "salt-marsh" },
        tokenizer: "o200k",
      });
      expect("output" in kaelSearch).toBe(true);
      if ("output" in kaelSearch) {
        const text = renderHistoryResult(kaelSearch.output);
        expect(text).toContain('Search "salt-marsh" in c1 — 1 match');
        expect(text).toContain("[2] assistant: ");
        expect(text).toContain('Open: thread_history({"ref":"c1","around":2})');
      }

      // Capped scan reports where it stopped and gives a continuation call that finds later matches
      const bulkTurns: Array<typeof schema.turns.$inferInsert> = [];
      const bulkBlocks: Array<typeof schema.turnBlocks.$inferInsert> = [];
      let parentId = lastTurnId;
      for (let i = 0; i < 605; i += 1) {
        const id = crypto.randomUUID() as TurnId;
        const pos = nextPosition++;
        bulkTurns.push({
          id,
          threadId: OWNER_THREAD_ID,
          parentTurnId: parentId,
          position: pos,
          role: "user",
          origin: "writer",
          status: "complete",
          totalInputTokens: 0,
          totalOutputTokens: 0,
          totalCostUsd: "0",
          responseCount: 0,
        } as never);
        bulkBlocks.push({
          id: crypto.randomUUID(),
          turnId: id,
          blockType: "text",
          sequence: 0,
          modelText: "CAPPED_FALSE_POSITIVE_TOKEN",
          content: {
            type: "reference",
            kind: "document",
            documentId: "00000000-0000-4000-8000-0000000007d1",
            uri: "ch1.md",
            text: "@ch1.md",
            read: { revision: "1", result: { text: "CAPPED_FALSE_POSITIVE_TOKEN" } },
          },
        } as never);
        parentId = id;
      }
      const realMatchTurnId = crypto.randomUUID() as TurnId;
      bulkTurns.push({
        id: realMatchTurnId,
        threadId: OWNER_THREAD_ID,
        parentTurnId: parentId,
        position: nextPosition++,
        role: "user",
        origin: "writer",
        status: "complete",
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalCostUsd: "0",
        responseCount: 0,
      } as never);
      bulkBlocks.push({
        id: crypto.randomUUID(),
        turnId: realMatchTurnId,
        blockType: "text",
        sequence: 0,
        modelText: "Real discussion of CAPPED_FALSE_POSITIVE_TOKEN at the end.",
        content: { text: "Real discussion of CAPPED_FALSE_POSITIVE_TOKEN at the end." },
      } as never);
      await db.insert(schema.turns).values(bulkTurns);
      await db.insert(schema.turnBlocks).values(bulkBlocks);
      lastTurnId = realMatchTurnId;
      await db
        .update(schema.threads)
        .set({ activeLeafTurnId: realMatchTurnId })
        .where(eq(schema.threads.id, OWNER_THREAD_ID));

      // Single-query search skips 605 false positives and finds the real match at turn 608 directly (no scanStoppedAt/continueSearch)
      const fullSearch = await readThreadHistory({
        repos,
        registry,
        caller: await requireThread(OWNER_THREAD_ID),
        input: { query: "CAPPED_FALSE_POSITIVE_TOKEN", limit: 5, before: 700 },
        tokenizer: "o200k",
      });
      expect("output" in fullSearch && fullSearch.output.view === "search").toBe(true);
      if ("output" in fullSearch && fullSearch.output.view === "search") {
        expect(fullSearch.output.matches.map((m) => m.number)).toEqual([608]);
        expect(fullSearch.output.hasMore).toBe(false);
        const rendered = renderHistoryResult(fullSearch.output);
        expect(rendered).toContain('Search "CAPPED_FALSE_POSITIVE_TOKEN" in c1 — 1 match');
      }
    });

    it("anchors handed-off child reads at originTurnId when owner switched branches before cutoff, and projects excerpts", async () => {
      const u1 = await appendTurn({
        role: "user",
        blocks: [{ blockType: "text", modelText: "Start", content: { text: "Start" } }],
      });
      const a1 = await appendTurn({
        role: "assistant",
        blocks: [
          { blockType: "text", modelText: "Initial reply", content: { text: "Initial reply" } },
        ],
      });
      const u2Old = await appendTurn({
        role: "user",
        blocks: [
          { blockType: "text", modelText: "OLD_BRANCH_USER", content: { text: "OLD_BRANCH_USER" } },
        ],
      });
      const a2Old = await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "OLD_BRANCH_REPLY",
            content: { text: "OLD_BRANCH_REPLY" },
          },
        ],
      });
      expect(u1).toBeTruthy();
      expect(u2Old).toBeTruthy();

      // Create handed-off child anchored at a2Old
      const childDraft = newDraftId();
      await db.insert(schema.drafts).values({
        id: childDraft,
        projectId: PROJECT_ID,
        createdBy: USER_ID,
      });
      await db.insert(schema.threads).values({
        draftId: childDraft,
        id: CHILD_THREAD_ID,
        rootThreadId: CHILD_THREAD_ID,
        projectId: PROJECT_ID,
        createdByUserId: USER_ID,
        ref: "c2",
        originType: "handoff",
        originTurnId: a2Old,
      });

      // Owner switches to a new branch from a1
      const u2New = await appendTurn({
        parentTurnId: a1,
        position: 5,
        role: "user",
        blocks: [
          { blockType: "text", modelText: "NEW_BRANCH_USER", content: { text: "NEW_BRANCH_USER" } },
        ],
      });
      const a2New = await appendTurn({
        parentTurnId: u2New,
        position: 6,
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: "NEW_BRANCH_REPLY",
            content: { text: "NEW_BRANCH_REPLY" },
          },
        ],
      });
      await db
        .update(schema.threads)
        .set({ activeLeafTurnId: a2New })
        .where(eq(schema.threads.id, OWNER_THREAD_ID));

      const child = await requireThread(CHILD_THREAD_ID);
      const res = await readThreadHistory({
        repos,
        registry,
        caller: child,
        input: { ref: "c1" },
        tokenizer: "o200k",
      });
      expect("output" in res).toBe(true);
      if ("output" in res) {
        const text = renderHistoryResult(res.output);
        expect(text).toContain("OLD_BRANCH_USER");
        expect(text).toContain("OLD_BRANCH_REPLY");
        expect(text).not.toContain("NEW_BRANCH_USER");
      }

      // readConversationExcerpt projects the exact cutoff turns for handoff seed
      const owner = await requireThread(OWNER_THREAD_ID);
      const excerpt = await readConversationExcerpt({
        repos,
        registry,
        thread: owner,
        cutoffTurnId: a2Old,
        refForHints: "c1",
      });
      expect(excerpt.totalTurns).toBe(4);
      expect(excerpt.compactions).toEqual([]);
      expect(excerpt.turns.map((t) => [t.ordinal, t.role, t.text])).toEqual([
        [3, "user", "OLD_BRANCH_USER"],
        [4, "assistant", "OLD_BRANCH_REPLY"],
      ]);
    });

    it("prints long messages whole and shrinks the page window to fit PAGE_TOKENS with accurate Earlier/Later pointers", async () => {
      // Each message is ~3,000 tokens so only 2 fit in PAGE_TOKENS (8,000), while all 4 stay well under EXPAND_TOKENS (16,000).
      const makeLongMessage = (marker: string) =>
        `${"north south east west harbor lantern salt dock ".repeat(200)}${marker}`;

      await appendTurn({
        role: "user",
        blocks: [
          {
            blockType: "text",
            modelText: makeLongMessage("END_MSG_1"),
            content: { text: makeLongMessage("END_MSG_1") },
          },
        ],
      });
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: makeLongMessage("END_MSG_2"),
            content: { text: makeLongMessage("END_MSG_2") },
          },
        ],
      });
      await appendTurn({
        role: "user",
        blocks: [
          {
            blockType: "text",
            modelText: makeLongMessage("END_MSG_3"),
            content: { text: makeLongMessage("END_MSG_3") },
          },
        ],
      });
      await appendTurn({
        role: "assistant",
        blocks: [
          {
            blockType: "text",
            modelText: makeLongMessage("END_MSG_4"),
            content: { text: makeLongMessage("END_MSG_4") },
          },
        ],
      });

      const caller = await requireThread(OWNER_THREAD_ID);

      // Default tail (limit 8): shrinks to turns 3–4, prints both whole (no truncation), Earlier points at before: 3
      const tailRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: {},
        tokenizer: "o200k",
      });
      expect("output" in tailRes && tailRes.output.view === "page").toBe(true);
      if ("output" in tailRes && tailRes.output.view === "page") {
        expect(tailRes.output.turns.map((t) => t.number)).toEqual([3, 4]);
        expect(tailRes.output.windowStart).toBe(3);
        expect(tailRes.output.windowEnd).toBe(4);
        const text = renderHistoryResult(tailRes.output);
        expect(text).toContain("Conversation c1 · 4 turns · showing 3–4");
        expect(text).toContain("END_MSG_3");
        expect(text).toContain("END_MSG_4");
        expect(text).not.toContain("END_MSG_1");
        expect(text).not.toContain("END_MSG_2");
        expect(text).not.toMatch(/\[\+[\d,]+ tokens/);
        expect(text).toContain('Earlier: thread_history({"ref":"c1","before":3})');
        expect(text).not.toContain("Later:");
      }

      // from: 1 anchors at start and drops newest entries, Later points at from: 3
      const fromRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { from: 1 },
        tokenizer: "o200k",
      });
      expect("output" in fromRes && fromRes.output.view === "page").toBe(true);
      if ("output" in fromRes && fromRes.output.view === "page") {
        expect(fromRes.output.turns.map((t) => t.number)).toEqual([1, 2]);
        const text = renderHistoryResult(fromRes.output);
        expect(text).toContain("Conversation c1 · 4 turns · showing 1–2");
        expect(text).toContain("END_MSG_1");
        expect(text).toContain("END_MSG_2");
        expect(text).not.toMatch(/\[\+[\d,]+ tokens/);
        expect(text).not.toContain("Earlier:");
        expect(text).toContain('Later: thread_history({"ref":"c1","from":3})');
      }

      // around: 2 keeps 2 and its closest fitting neighbor, dropping farthest entries with accurate Earlier/Later
      const aroundRes = await readThreadHistory({
        repos,
        registry,
        caller,
        input: { around: 2 },
        tokenizer: "o200k",
      });
      expect("output" in aroundRes && aroundRes.output.view === "page").toBe(true);
      if ("output" in aroundRes && aroundRes.output.view === "page") {
        expect(aroundRes.output.turns.map((t) => t.number)).toEqual([1, 2]);
        const text = renderHistoryResult(aroundRes.output);
        expect(text).toContain("END_MSG_1");
        expect(text).toContain("END_MSG_2");
        expect(text).toContain('Later: thread_history({"ref":"c1","from":3})');
      }

      // Append user [5] + in-progress assistant [6]: from: 1 drops [3..5] so [6] is NOT contiguous and stays hidden with Later: from: 3;
      // tail anchors at [5] so [6] IS contiguous and appears in In progress:
      await appendTurn({
        role: "user",
        blocks: [
          {
            blockType: "text",
            modelText: "Next question",
            content: { text: "Next question" },
          },
        ],
      });
      await appendTurn({
        role: "assistant",
        status: "streaming",
        blocks: [
          {
            blockType: "text",
            modelText: "LIVE_STREAMING_REPLY",
            content: { text: "LIVE_STREAMING_REPLY" },
          },
        ],
      });
      const callerWithLive = await requireThread(OWNER_THREAD_ID);
      const fromWithLive = await readThreadHistory({
        repos,
        registry,
        caller: callerWithLive,
        input: { from: 1 },
        tokenizer: "o200k",
      });
      expect("output" in fromWithLive && fromWithLive.output.view === "page").toBe(true);
      if ("output" in fromWithLive && fromWithLive.output.view === "page") {
        expect(fromWithLive.output.turns.map((t) => t.number)).toEqual([1, 2]);
        expect(fromWithLive.output.inProgress).toEqual([]);
        expect(fromWithLive.output.windowStart).toBe(1);
        expect(fromWithLive.output.windowEnd).toBe(2);
        expect(fromWithLive.output.later).toEqual({ ref: "c1", from: 3 });
      }
      const tailWithLive = await readThreadHistory({
        repos,
        registry,
        caller: callerWithLive,
        input: {},
        tokenizer: "o200k",
      });
      expect("output" in tailWithLive && tailWithLive.output.view === "page").toBe(true);
      if ("output" in tailWithLive && tailWithLive.output.view === "page") {
        expect(tailWithLive.output.turns.map((t) => t.number)).toEqual([3, 4, 5]);
        expect(tailWithLive.output.inProgress.map((t) => t.number)).toEqual([6]);
        expect(tailWithLive.output.windowStart).toBe(3);
        expect(tailWithLive.output.windowEnd).toBe(6);
        expect(tailWithLive.output.earlier).toEqual({ ref: "c1", before: 3 });
        expect(tailWithLive.output.later).toBeUndefined();
      }
    });
  });
}
