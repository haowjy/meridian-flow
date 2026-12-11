import { numberedView } from "@meridian/agent-edit";
import type { JsonObject } from "@meridian/contracts/threads";
import { NO_OVERRIDES } from "@meridian/contracts/threads";
import {
  type ContentPart,
  estimateRequestTokens,
  type GenerateRequest,
} from "@meridian-flow/runtime/gateway";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { processDetachedWork } from "../../../shared/detached-work.js";
import {
  CompactionMetadataCodec,
  encodeMediaInclusionMetadata,
  loadThreadConversationContext,
} from "../../threads/index.js";
import { turnGraph } from "../../threads/ports/turn-graph.js";
import { MediaResolutionError } from "../ports/media-resolver.js";
import { createConversationSummarizer } from "../summary/conversation-summarizer.js";
import { editDocumentText, grepDocumentText, readDocumentText } from "../tools/document-text.js";
import { jsonContent } from "../tools/tool-content.js";
import { createCompactionFixture } from "./__tests__/compaction-db-fixture.js";
import { bytesMedia } from "./__tests__/media-test-support.js";
import { scriptedSummarizer } from "./__tests__/scripted-summarizer.js";
import { scriptedGateway } from "./__tests__/test-gateway.js";
import { keepOpenInstructions } from "./compaction/important-files.js";
import { projectActiveHistory } from "./compaction/project.js";
import type { DeliveryBoundary, RunStartBoundary } from "./delivery/runtime-delivery.js";
import { createOrchestrator } from "./orchestrator.js";
import { createPrefixCacheStateService } from "./prefix-cache-state.js";
import { assembleNextTurnContext } from "./turn-context-assembly.js";

function promptBytes(request: GenerateRequest) {
  return JSON.stringify({
    messages: request.messages,
    tools: request.tools,
    promptCacheKey: request.promptCacheKey,
  });
}

function expectStablePrefix(previous: GenerateRequest, next: GenerateRequest) {
  expect(next.tools).toEqual(previous.tools);
  expect(next.promptCacheKey).toBe(previous.promptCacheKey);
  expect(JSON.stringify(next.messages.slice(0, previous.messages.length - 1))).toBe(
    JSON.stringify(previous.messages.slice(0, -1)),
  );
}

const url = process.env.DATABASE_URL;
if (!url || !["1", "true"].includes(process.env.RUN_DB_TESTS ?? ""))
  describe.skip("compaction protocol", () => {});
else
  describe("compaction protocol", async () => {
    const schema = await import("@meridian/database/schema");
    const { assertThrowawayDatabaseForRunDbTests } = await import(
      "@meridian/database/__test-support__/db-fixtures"
    );
    const { deleteDrizzleRows } = await import("../../../test-support/drizzle-reset.js");
    const { createDrizzleNoticePort } = await import(
      "../../notices/adapters/drizzle-notice-port.js"
    );
    const { createDrizzleRunClaim } = await import("../adapters/drizzle-run-claim.js");
    assertThrowawayDatabaseForRunDbTests(url);
    const { assertPublicationHooks, openAuditedDatabase } = await import(
      "../../../test-support/run-state-publication.js"
    );
    const audited = await openAuditedDatabase(url, { max: 8 });
    const db = audited.db;
    beforeEach(() => deleteDrizzleRows(db, [schema.users]));
    afterAll(() => audited.close());
    afterEach(() => assertPublicationHooks(db));

    const fixture = createCompactionFixture(db);

    async function addImagePrompt(
      rig: Awaited<ReturnType<typeof fixture>>,
      images: Array<{ key: string; sizeBytes: number; included: boolean }>,
    ) {
      const previous = (await rig.repos.turns.listByThread(rig.threadId)).at(-1);
      const userTurn = await rig.repos.turns.create({
        threadId: rig.threadId,
        prevTurnId: previous?.id,
        role: "user",
        origin: "writer",
        status: "complete",
      });
      await rig.repos.blocks.create({
        turnId: userTurn.id,
        blockType: "text",
        sequence: 0,
        content: "Image references.",
        textContent: "Image references.",
        status: "complete",
      });
      const savedImages = await Promise.all(
        images.map(async ({ key }, sequence) => {
          const documentId = `image-${key}`;
          const uri = `.meridian/scratch/${key}.png`;
          const block = await rig.repos.blocks.create({
            turnId: userTurn.id,
            blockType: "media",
            sequence: sequence + 1,
            content: {
              type: "media",
              ref: { documentId, uri },
              mediaType: "image/png",
              sizeBytes: 5,
              name: `${key}.png`,
            },
            status: "complete",
          });
          return { block, documentId, uri };
        }),
      );
      const excluded = savedImages.filter((_, index) => !images[index]?.included);
      let exclusionTurnId = userTurn.id;
      if (excluded.length > 0) {
        const breaks = excluded.map(({ block, uri }) => ({
          blockId: block.id,
          uri,
          mediaType: "image/png",
          reason: "budget_eviction" as const,
        }));
        const notice = await rig.repos.turns.create({
          threadId: rig.threadId,
          prevTurnId: userTurn.id,
          role: "system",
          origin: "system",
          status: "complete",
          metadata: encodeMediaInclusionMetadata(breaks),
        });
        await rig.repos.blocks.create({
          turnId: notice.id,
          blockType: "text",
          sequence: 0,
          content: `Media context changed.\n${breaks.map(({ uri }) => `Removed the image ${uri} to fit the media budget.`).join("\n")}`,
          textContent: `Media context changed.\n${breaks.map(({ uri }) => `Removed the image ${uri} to fit the media budget.`).join("\n")}`,
          status: "complete",
        });
        exclusionTurnId = notice.id;
      }
      for (const [index, { block }] of savedImages.entries()) {
        await rig.repos.mediaInclusions.set({
          threadId: rig.threadId,
          blockId: block.id,
          partIndex: 0,
          decisionTurnId: images[index]?.included ? userTurn.id : exclusionTurnId,
          included: images[index]?.included ?? false,
        });
      }
      const assets = new Map(images.map((image) => [`image-${image.key}`, image]));
      const resolutionCounts = new Map<string, number>();
      rig.deps.mediaResolver = {
        async resolve(_context, { ref: reference }) {
          if (!("documentId" in reference)) return null;
          resolutionCounts.set(
            reference.documentId,
            (resolutionCounts.get(reference.documentId) ?? 0) + 1,
          );
          const asset = assets.get(reference.documentId);
          if (asset?.key === "transient") throw new MediaResolutionError("retry later");
          if (!asset) return null;
          return bytesMedia({
            data: `data:image/png;base64,${asset.key}`,
            sizeBytes: asset.sizeBytes,
          });
        },
      };
      return { userTurn, savedImages, assets, resolutionCounts };
    }

    function requestImageData(request: GenerateRequest) {
      return request.messages
        .flatMap((message): readonly ContentPart[] => message.content)
        .filter((part) => part.type === "media")
        .map((part) => ("data" in part.source ? part.source.data : part.source));
    }

    async function imageFixture(
      options: { summarizer?: ReturnType<typeof scriptedSummarizer> } = {},
    ) {
      const rig = await fixture({ history: "old history ".repeat(8000), ...options });
      rig.setThreshold(6000);
      return rig;
    }

    async function documentTail(rig: Awaited<ReturnType<typeof fixture>>, allKinds = false) {
      for (const [name, documentText] of [
        ["read", readDocumentText],
        ["edit", editDocumentText],
        ["grep", grepDocumentText],
      ] as const)
        rig.deps.toolRegistry.register({
          source: "core",
          definition: { type: "function", name, description: name, inputSchema: {} },
          input: z.unknown(),
          execution: { type: "server", handler: async () => null },
          documentText,
        });
      const answer = (await rig.repos.turns.listByThread(rig.threadId)).at(-1)!;
      const records = allKinds
        ? [
            { id: "stale-read", command: "read", revision: "old" },
            { id: "fresh-read", command: "read", revision: "new" },
            { id: "stale-write", command: "edit", revision: "old" },
            { id: "fresh-write", command: "edit", revision: "new" },
            { id: "grep", command: "grep", revision: "old" },
            { id: "failed-write", command: "edit", revision: "old" },
          ]
        : [{ id: "stale-read", command: "read", revision: "old" }];
      let sequence = 1;
      const results = [];
      for (const record of records) {
        const uri = "manuscript/chapter";
        const isGrep = record.command === "grep";
        const toolName = isGrep ? "grep" : record.command === "read" ? "read" : "edit";
        const staleText = `${record.id.toUpperCase()} TEXT`;
        await rig.repos.blocks.create({
          turnId: answer.id,
          blockType: "tool_use",
          sequence: sequence++,
          status: "complete",
          content: {
            toolCallId: record.id,
            toolName,
            input: isGrep
              ? { pattern: "dragon" }
              : {
                  path: uri,
                  ...(record.command === "edit"
                    ? { edits: [{ oldText: staleText, newText: staleText, in: "b41" }] }
                    : {}),
                },
          },
        });
        const stored = isGrep
          ? {
              files: [
                {
                  uri,
                  matches: [{ excerpt: "STALE SEARCH TEXT", blockHash: "b42" }],
                  matchCount: 7,
                },
                {
                  uri: "kb/fresh",
                  matches: [{ excerpt: "FRESH SEARCH TEXT" }],
                  matchCount: 1,
                },
              ],
              totalFiles: 2,
              exact: true,
            }
          : record.id === "failed-write"
            ? "Write did not land"
            : staleText;
        results.push(
          await rig.repos.blocks.create({
            turnId: answer.id,
            blockType: "tool_result",
            sequence: sequence++,
            status: "complete",
            content: {
              toolCallId: record.id,
              toolName,
              content: jsonContent(stored),
              ...(isGrep ? { result: stored } : {}),
              isError: record.id === "failed-write",
              metadata: {
                documentRevisions: [
                  {
                    documentId: "chapter",
                    uri,
                    revision: record.revision,
                  },
                  ...(isGrep ? [{ documentId: "fresh", uri: "kb/fresh", revision: "new" }] : []),
                ],
              },
            },
          }),
        );
      }
      return { answer, results };
    }

    it("freezes stale text elisions with the epoch and preserves successor request bytes", async () => {
      const usage = { inputTokens: 100, outputTokens: 10 };
      const rig = await fixture({ gateway: scriptedGateway({ usage }) });
      rig.setThreshold(12_000);
      const turnsBefore = await rig.repos.turns.listByThread(rig.threadId);
      const old = turnsBefore.at(-2)!;
      const [oldBlock] = await rig.repos.blocks.listByTurn(old.id);
      await rig.repos.blocks.upsert({
        ...oldBlock,
        content: "old history ".repeat(9000),
        textContent: "old history ".repeat(9000),
      });
      await rig.repos.blocks.create({
        turnId: old.id,
        blockType: "text",
        sequence: 1,
        status: "complete",
        content: {
          type: "reference",
          kind: "document",
          text: "Old chapter",
          documentId: "00000000-0000-4000-8000-000000000099",
          uri: "kb/old-chapter",
          read: { result: "OLD SUMMARIZED CHAPTER", revision: "old" },
        },
      });
      const { results } = await documentTail(rig, true);
      const current = vi.fn(
        async ({ documentIds }: { documentIds: readonly string[] }) =>
          new Map(documentIds.map((id) => [id, "new"])),
      );
      rig.deps.documentRevisions.current = current;
      rig.deps.referenceReader.read = async () => ({
        result: "STALE REFERENCE TEXT",
        revision: "old",
      });
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [
          {
            type: "function",
            name: "thread_history",
            description: "Read earlier turns.",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        userText: "Continue Chapter",
        userBlocks: [
          { type: "text", text: "Continue " },
          {
            type: "reference",
            kind: "document",
            text: "Chapter",
            documentId: "00000000-0000-4000-8000-000000000012",
            uri: "manuscript/chapter",
          },
        ],
      });
      expect((await run.execute()).status).toBe("complete");
      expect(current).toHaveBeenCalledTimes(2);
      expect(rig.summarizer.calls[0].changedDocuments).toEqual([
        "kb/old-chapter",
        "manuscript/chapter",
      ]);
      const c = await rig.repos.turns.findById(run.executionTurnId);
      if (!c) throw new Error("Expected the completed compaction turn");
      expect(c).toMatchObject({
        role: "compaction",
        status: "complete",
        metadata: { elisions: expect.any(Array) },
      });
      expect(c.promptBakeId).not.toBeNull();
      expect((c.metadata as JsonObject).elisions).toHaveLength(5);
      const first = rig.gateway.requests[0];
      const before = rig.summarizer.calls[0].requestInHand!;
      expect(first.messages[0]).toEqual(before.messages[0]);
      expect(first.messages[1]).not.toEqual(before.messages[1]);
      expect(JSON.stringify(first.messages[1])).toContain(
        "Summary of this conversation's earlier turns (still readable with thread_history)",
      );
      const bytes = promptBytes(first);
      for (const text of [
        "STALE-READ TEXT",
        "STALE-WRITE TEXT",
        "STALE SEARCH TEXT",
        "STALE REFERENCE TEXT",
      ])
        expect(bytes).not.toContain(text);
      for (const text of [
        "FRESH-READ TEXT",
        "FRESH-WRITE TEXT",
        "FRESH SEARCH TEXT",
        "FAILED-WRITE TEXT",
        "Write did not land",
      ])
        expect(bytes).toContain(text);
      const thread = (await rig.repos.threads.findById(rig.threadId))!;
      const turns = await rig.repos.turns.listByThread(rig.threadId);
      const blocks = await rig.repos.blocks.listByThread(rig.threadId);
      const b = turns.at(-1)!;
      const rebuilt = await assembleNextTurnContext({
        promptHintsFor: () => [],
        compactionPolicyFor: rig.deps.compactionPolicyFor,
        thread,
        turns: turns.filter((t) => t.position < b.position),
        blocks: blocks.filter(
          (blk) => turns.find((t) => t.id === blk.turnId)!.position < b.position,
        ),
        agentRevisions: rig.deps.agentRevisions,
        agentCatalog: { followRemovedModel: async (_userId, _projectId, _thread, bound) => bound },
        threads: rig.repos.threads,
        toolRegistry: rig.deps.toolRegistry,
        baseTools: [],
        gateway: rig.deps.gateway,
        promptBakes: rig.repos.promptBakes,
        workContext: rig.deps.workContext,
      });
      expect(promptBytes(rebuilt.generateRequest)).toBe(bytes);
      expect((await rig.repos.blocks.findById(results[0].id))!.content).toMatchObject({
        content: [{ type: "text", text: "STALE-READ TEXT" }],
      });
      usage.inputTokens = 50_000;
      rig.setThreshold(100_000);
      await (
        await rig.orchestrator.prepare({
          threadId: rig.threadId,
          tools: [],
          userText: "Continue further.",
        })
      ).execute();
      expect(JSON.stringify(rig.gateway.requests[1].messages.slice(0, first.messages.length))).toBe(
        JSON.stringify(first.messages),
      );
      expect(promptBytes(rig.gateway.requests[1])).not.toContain("STALE-READ TEXT");
      expect(promptBytes(rig.gateway.requests[1])).toContain(
        "Built-ins no longer available: thread_history.",
      );
      const afterToolUpdate = await loadThreadConversationContext(rig.repos, thread);
      const projected = projectActiveHistory(afterToolUpdate.turns, afterToolUpdate.blocks, thread);
      expect(projected.blocks.find((b) => b.turnId === `${c.id}:summary`)?.textContent).toContain(
        "Summary of this conversation's earlier turns (still readable with thread_history)",
      );
      rig.setThreshold(12_000);
      rig.deps.documentRevisions.current = async ({ documentIds }) =>
        new Map(documentIds.map((id) => [id, "newer"]));
      const secondRun = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue again.",
      });
      expect((await secondRun.execute()).status).toBe("complete");
      const secondC = (await rig.repos.turns.listByThread(rig.threadId))
        .reverse()
        .find((turn) => turn.role === "compaction" && turn.status === "complete")!;
      expect(secondC.role).toBe("compaction");
      expect(rig.summarizer.calls[1].changedDocuments).not.toContain("kb/old-chapter");
      expect(rig.summarizer.calls[1].changedDocuments).not.toContain("chapter");
      const retained = JSON.stringify(rig.summarizer.calls[1].retainedMessages);
      expect(retained).toContain("Cleared at compaction");
      expect(retained).not.toContain("STALE-READ TEXT");
      const secondElisions = (secondC.metadata as JsonObject).elisions as JsonObject[];
      expect(secondElisions.some((elision) => elision.blockId === results[1].id)).toBe(true);
      expect(secondElisions.some((elision) => elision.blockId === results[0].id)).toBe(false);
      expect(promptBytes(rig.gateway.requests.at(-1)!)).not.toContain("FRESH-READ TEXT");
      expect((await rig.repos.blocks.findById(results[1].id))!.content).toMatchObject({
        content: [{ type: "text", text: "FRESH-READ TEXT" }],
      });
    });

    it("re-queries after a moved leaf and catches an edit between successor attempts", async () => {
      const rig = await fixture();
      await documentTail(rig);
      let revision = "old";
      const seen: string[] = [];
      rig.deps.documentRevisions.current = async ({ documentIds }) => {
        seen.push(revision);
        return new Map(documentIds.map((id) => [id, revision]));
      };
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      const read = rig.deps.workContext.readBinding;
      let attempts = 0;
      rig.deps.workContext.readBinding = async (...args) => {
        if (++attempts === 1) {
          revision = "new";
          await rig.send(rig.threadId, "moved leaf");
        }
        return read(...args);
      };
      expect((await run.execute()).status).toBe("complete");
      expect(seen).toEqual(["old", "old", "new"]);
      expect(promptBytes(rig.gateway.requests[0])).not.toContain("STALE-READ TEXT");
      expect(rig.summarizer.calls).toHaveLength(1);
    });

    it("a failed revision query fails closed without failing a paid compaction", async () => {
      const rig = await fixture();
      await documentTail(rig);
      rig.deps.documentRevisions.current = async () => {
        throw new Error("authority unavailable");
      };
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      expect((await run.execute()).status).toBe("complete");
      expect(promptBytes(rig.gateway.requests[0])).not.toContain("STALE-READ TEXT");
    });

    it("fork cutoffs inherit only their own C", async () => {
      const rig = await fixture();
      const { answer, results } = await documentTail(rig);
      const source = (await rig.repos.threads.findById(rig.threadId))!;
      const { thread: forkBefore } = await rig.repos.threads.createDerivedPrimary({
        overrides: NO_OVERRIDES,
        aiWriteMode: "direct",
        id: crypto.randomUUID(),
        source,
        workId: source.workId,
        userId: source.userId,
        projectId: source.projectId,
        originType: "fork",
        originTurnId: answer.id,
      });
      async function projected(fork: typeof source) {
        const context = await loadThreadConversationContext(rig.repos, fork);
        return projectActiveHistory(context.turns, context.blocks, fork);
      }
      const before = JSON.stringify(await projected(forkBefore));
      rig.deps.documentRevisions.current = async ({ documentIds }) =>
        new Map(documentIds.map((id) => [id, "new"]));
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      await run.execute();
      const c = (await rig.repos.turns.findById(run.executionTurnId))!;
      const { thread: forkAfter } = await rig.repos.threads.createDerivedPrimary({
        overrides: NO_OVERRIDES,
        aiWriteMode: "direct",
        id: crypto.randomUUID(),
        source,
        workId: source.workId,
        userId: source.userId,
        projectId: source.projectId,
        originType: "fork",
        originTurnId: c.id,
      });
      expect(JSON.stringify(await projected(forkBefore))).toBe(before);
      expect(JSON.stringify(await projected(forkAfter))).not.toContain("STALE-READ TEXT");
      expect(
        (await projected(forkAfter)).blocks.find((b) => b.id === results[0].id)?.content,
      ).toMatchObject({
        content: [{ type: "text", text: expect.stringContaining("Cleared at compaction") }],
      });
    });

    it("sends no image block of a forgotten message and reads no asset for it (C11)", async () => {
      const rig = await imageFixture();
      const { userTurn, resolutionCounts } = await addImagePrompt(rig, [
        { key: "forgotten", sizeBytes: 1024, included: true },
      ]);
      const failed = await rig.repos.turns.create({
        threadId: rig.threadId,
        prevTurnId: userTurn.id,
        role: "assistant",
        origin: "assistant",
        status: "error",
      });
      const movedOn = await rig.repos.turns.create({
        threadId: rig.threadId,
        prevTurnId: failed.id,
        role: "user",
        origin: "writer",
        status: "complete",
      });
      await rig.repos.blocks.create({
        turnId: movedOn.id,
        blockType: "text",
        sequence: 0,
        content: "Never mind that.",
        textContent: "Never mind that.",
        status: "complete",
      });
      await rig.repos.turns.forgetTurns([userTurn.id, failed.id], movedOn.id);

      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      expect((await run.execute()).status).toBe("complete");
      expect([...resolutionCounts.keys()]).toEqual([]);
      const request = JSON.stringify(rig.gateway.requests);
      expect(requestImageData(rig.gateway.requests[0])).toEqual([]);
      expect(request).not.toContain("Removed .meridian/scratch/");
    });

    it("re-admits a retained eviction on C and makes B match its stored rebuild", async () => {
      const rig = await imageFixture();
      const { savedImages } = await addImagePrompt(rig, [
        { key: "retained", sizeBytes: 1024 * 1024, included: false },
      ]);
      const imageData = "data:image/png;base64,retained";
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });

      expect((await run.execute()).status).toBe("complete");
      const turns = await rig.repos.turns.listByThread(rig.threadId);
      const compaction = turns.find((turn) => turn.role === "compaction");
      if (!compaction) throw new Error("Missing compaction turn");
      expect(
        (await rig.repos.mediaInclusions.listByThread(rig.threadId)).filter(
          (row) => row.blockId === savedImages[0]?.block.id && row.decisionTurnId === compaction.id,
        ),
      ).toEqual([
        {
          threadId: rig.threadId,
          blockId: savedImages[0]?.block.id,
          partIndex: 0,
          decisionTurnId: compaction.id,
          included: true,
        },
      ]);

      const request = rig.gateway.requests[0];
      expect(requestImageData(request)).toContain(imageData);
      const summary = (await rig.repos.blocks.listByTurn(compaction.id)).find(
        (block) => block.blockType === "custom",
      );
      const tokensAfter = (summary?.content as { props?: { tokensAfter?: unknown } } | null)?.props
        ?.tokensAfter;
      expect(tokensAfter).toBe(
        estimateRequestTokens({ request, baseline: null, tokenizer: "o200k" }),
      );
      const thread = await rig.repos.threads.findById(rig.threadId);
      if (!thread) throw new Error("Missing thread");
      const rebuilt = await assembleNextTurnContext({
        promptHintsFor: () => [],
        compactionPolicyFor: rig.deps.compactionPolicyFor,
        thread,
        turns: turns.slice(0, -1),
        blocks: (await rig.repos.blocks.listByThread(rig.threadId)).filter(
          (block) => block.turnId !== turns.at(-1)?.id,
        ),
        agentRevisions: rig.deps.agentRevisions,
        agentCatalog: { followRemovedModel: async (_userId, _projectId, _thread, bound) => bound },
        threads: rig.repos.threads,
        toolRegistry: rig.deps.toolRegistry,
        baseTools: [],
        gateway: rig.deps.gateway,
        mediaResolver: rig.deps.mediaResolver,
        mediaInclusions: rig.repos.mediaInclusions,
        promptBakes: rig.repos.promptBakes,
        workContext: rig.deps.workContext,
      });
      expect(promptBytes(request)).toBe(promptBytes(rebuilt.generateRequest));
    });

    it("does not persist candidate decisions when compaction fails", async () => {
      const rig = await imageFixture({
        summarizer: scriptedSummarizer(async () => ({
          kind: "failed",
          error: new Error("summary failed"),
          modelResponses: [],
        })),
      });
      const { savedImages } = await addImagePrompt(rig, [
        { key: "retained", sizeBytes: 1024 * 1024, included: false },
      ]);
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });

      expect((await run.execute()).status).toBe("error");
      const compaction = (await rig.repos.turns.listByThread(rig.threadId)).find(
        (turn) => turn.role === "compaction",
      );
      if (!compaction) throw new Error("Missing compaction turn");
      expect(
        (await rig.repos.mediaInclusions.listByThread(rig.threadId)).filter(
          (row) => row.blockId === savedImages[0]?.block.id,
        ),
      ).toHaveLength(1);
      expect(rig.gateway.requests).toEqual([]);
      expect(compaction.status).toBe("error");
    });

    it("recovers through warm-summary overflow via rolling fallback without charging either response twice", async () => {
      const gateway = scriptedGateway();
      const original = gateway.stream;
      let summaries = 0;
      gateway.stream = async function* (request) {
        const isSummary = request.messages.some((message) =>
          message.content.some(
            (part) => part.type === "text" && part.text.includes("Summarize this conversation"),
          ),
        );
        if (!isSummary) {
          yield* original(request);
          return;
        }
        summaries++;
        yield { type: "usage", usage: { inputTokens: 100, outputTokens: 1 } };
        if (summaries === 1) {
          yield {
            type: "error",
            code: "context_overflow",
            message: "input length and max_tokens exceed context limit",
            retryable: false,
          };
        } else {
          yield {
            type: "end",
            result: {
              content: [{ type: "text", text: "The story's earlier work is complete." }],
              toolCalls: [],
              finishReason: "end_turn",
              usage: { inputTokens: 100, outputTokens: 10 },
              model: "gpt-5.6-luna",
              provider: "openai",
            },
          };
        }
      };
      const rig = await fixture({ gateway });
      const realSummarizer = createConversationSummarizer({
        keepOpenInstructions: keepOpenInstructions(numberedView),
        gateway: rig.deps.gateway,
        modelCall: rig.deps.modelCall,
        eventSink: rig.deps.eventSink,
        prefixCacheStateFor: async () => ({ state: "warm", reason: "reusable_prefix" }),
        modelRequestDebug: rig.deps.modelRequestDebug,
        toolRegistry: rig.deps.toolRegistry,
        compactionPolicyFor: rig.deps.compactionPolicyFor,
        config: { model: "gpt-5.6-luna" },
      });
      rig.deps.summarizer = realSummarizer;
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      expect((await run.execute()).status).toBe("complete");
      expect(summaries).toBe(2);
      const compactions = (await rig.repos.turns.listByThread(rig.threadId)).filter(
        (turn) => turn.role === "compaction",
      );
      expect(compactions).toHaveLength(1);
      expect(compactions[0]).toMatchObject({
        status: "complete",
        metadata: { summarizer: { path: "rolling", segments: 1 } },
      });
      const rows = await rig.repos.modelResponses.listByTurn(compactions[0].id);
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => [row.sequence, row.finishReason, row.predictedCacheState])).toEqual([
        [0, "error", "warm"],
        [1, "end_turn", "cold"],
      ]);
      const debits = await db.select().from(schema.creditTransactions);
      for (const row of rows) {
        expect(BigInt(row.millicredits ?? "0")).toBeGreaterThan(0n);
        expect(debits.filter((debit) => debit.usageEventId === row.id)).toHaveLength(1);
      }
    });

    it("uses rolling after provider overflow and stops after a second reply overflow", async () => {
      const gateway = scriptedGateway();
      let calls = 0;
      let summaries = 0;
      const requests: GenerateRequest[] = [];
      gateway.stream = async function* (request) {
        requests.push(request);
        const summary = request.messages.some((message) =>
          message.content.some(
            (part) => part.type === "text" && part.text.includes("Summarize this conversation"),
          ),
        );
        if (summary) {
          summaries++;
          yield {
            type: "end",
            result: {
              content: [{ type: "text", text: "The earlier work is complete." }],
              toolCalls: [],
              finishReason: "end_turn",
              usage: { inputTokens: 100, outputTokens: 10 },
              model: "gpt-5.6-luna",
              provider: "openai",
            },
          };
          return;
        }
        calls++;
        yield {
          type: "error",
          code: "context_overflow",
          message: "Provider window exceeded",
          retryable: false,
        };
      };
      const rig = await fixture({ gateway });
      rig.setThreshold(undefined);
      const real = createConversationSummarizer({
        keepOpenInstructions: keepOpenInstructions(numberedView),
        gateway: rig.deps.gateway,
        modelCall: rig.deps.modelCall,
        eventSink: rig.deps.eventSink,
        prefixCacheStateFor: async () => ({ state: "warm", reason: "reusable_prefix" }),
        modelRequestDebug: rig.deps.modelRequestDebug,
        toolRegistry: rig.deps.toolRegistry,
        compactionPolicyFor: rig.deps.compactionPolicyFor,
        config: { model: "gpt-5.6-luna" },
      });
      const inputs: Parameters<typeof real.summarize>[0][] = [];
      rig.deps.summarizer = {
        ...real,
        async summarize(input) {
          inputs.push(input);
          return real.summarize(input);
        },
      };
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      const result = await run.execute();
      expect(calls).toBe(2);
      expect(summaries).toBe(1);
      expect(inputs[0].knownTooLarge).toBe(true);
      expect(inputs[0].projection.blocks.some((block) => block.textContent === "Continue.")).toBe(
        false,
      );
      const turns = (await rig.repos.turns.listByThread(rig.threadId)).filter(
        (turn) => turn.role !== "system",
      );
      const [a, c, b] = turns.slice(-3);
      expect([a.role, c.role, b.role]).toEqual(["assistant", "compaction", "assistant"]);
      expect(a.status).toBe("complete");
      expect(await rig.repos.blocks.listByTurn(a.id)).toEqual([]);
      expect(c).toMatchObject({
        status: "complete",
        metadata: { summarizer: { path: "rolling", segments: 1 } },
      });
      expect(result.status).toBe("error");
      expect(b.error).toBe("This response failed.");
      const events = await db
        .select({ payload: schema.eventJournal.payload })
        .from(schema.eventJournal);
      expect(JSON.stringify(events)).toContain("context_window_exceeded");
      expect(await rig.inbox.selectPending(rig.threadId)).toEqual([]);
      expect(JSON.stringify(requests.at(-1))).toContain("The earlier work is complete.");
    });

    it.each(["complete", "failed", "cancelled"] as const)(
      "settles real summary responses on %s, with prediction, message count and debit",
      async (ending) => {
        let rig: Awaited<ReturnType<typeof fixture>>;
        const gateway = scriptedGateway();
        const original = gateway.stream;
        gateway.stream = async function* (request) {
          if (
            request.messages.some((message) =>
              message.content.some(
                (part) => part.type === "text" && part.text.includes("Summarize this conversation"),
              ),
            )
          ) {
            yield {
              type: "usage",
              usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 60 },
            };
            if (ending === "cancelled") {
              const current = await rig.runClaim.readRunningTurnId(rig.threadId);
              if (!current) throw new Error("Missing current summary");
              await rig.orchestrator.cancel(rig.threadId, current);
              rig.orchestrator.beginShutdown();
              return;
            }
            yield {
              type: "end",
              result: {
                model: "gpt-5.6-luna",
                provider: "openai",
                content: [{ type: "text", text: "Story facts and writer preferences." }],
                toolCalls: [],
                finishReason: ending === "failed" ? "max_tokens" : "end_turn",
                usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 60 },
              },
            };
            return;
          }
          yield* original(request);
        };
        rig = await fixture({ gateway });
        rig.deps.summarizer = createConversationSummarizer({
          keepOpenInstructions: keepOpenInstructions(numberedView),
          gateway: rig.deps.gateway,
          modelCall: rig.deps.modelCall,
          eventSink: rig.deps.eventSink,
          prefixCacheStateFor: createPrefixCacheStateService({ repos: rig.repos })
            .prefixCacheStateFor,
          modelRequestDebug: rig.deps.modelRequestDebug,
          toolRegistry: rig.deps.toolRegistry,
          compactionPolicyFor: rig.deps.compactionPolicyFor,
          config: { model: "disabled-cheap-model" },
        });
        const run = await rig.orchestrator.prepare({
          threadId: rig.threadId,
          tools: [],
          userText: "Continue.",
        });
        const terminal = await run.execute();
        expect(terminal.status).toBe(ending === "failed" ? "error" : ending);
        const c = await rig.repos.turns.findById(run.executionTurnId);
        expect(c).toMatchObject({
          status: ending === "failed" ? "error" : ending,
          metadata: {
            summarizer: { path: "rolling", segments: 1 },
            ...(ending === "failed" ? { reason: "max_tokens", phase: "summary" } : {}),
          },
        });
        if (ending === "failed") {
          const turns = await rig.repos.turns.listByThread(rig.threadId);
          const failedReply = turns.at(-1);
          expect(failedReply).toMatchObject({ role: "assistant", status: "error" });
          const events = await db
            .select({ payload: schema.eventJournal.payload })
            .from(schema.eventJournal);
          const serializedEvents = JSON.stringify(events);
          expect(serializedEvents).toContain('"code":"compaction_failed"');
          expect(serializedEvents).not.toContain('"code":"max_tokens"');
          expect(serializedEvents).toContain('"reason":"max_tokens"');
          expect(serializedEvents).toContain('"phase":"summary"');
        }
        const rows = await rig.repos.modelResponses.listByTurn(run.executionTurnId);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          inputTokens: 100,
          outputTokens: 10,
          requestMessageCount: 2,
          predictedCacheState: "cold",
          predictedCacheReason: "summary_transcript",
        });
        expect(BigInt(rows[0].millicredits ?? "0")).toBeGreaterThan(0n);
        const debits = (await db.select().from(schema.creditTransactions)).filter(
          (row) => row.usageEventId === rows[0].id,
        );
        expect(debits).toHaveLength(1);
        if (ending === "cancelled") {
          expect(await rig.inbox.selectPending(rig.threadId)).toHaveLength(1);
          await expect(processDetachedWork.drain(1_000)).resolves.toBe(true);
          expect(processDetachedWork.pendingTasks).toEqual([]);
        }
      },
    );

    it.each([true])(
      "reserves C at run start and commits B over an unchanged rebake (child=%s)",
      async (child) => {
        const rig = await fixture({ child });
        const run = await rig.orchestrator.prepare({
          threadId: rig.threadId,
          tools: [],
          userText: "Continue.",
        });
        const c = (await rig.repos.turns.listByThread(rig.threadId)).at(-1);
        if (!c) throw new Error("Missing reserved turn");
        if (c.role !== "compaction") {
          const result = await run.execute();
          throw new Error(JSON.stringify(result));
        }
        expect(c).toMatchObject({ role: "compaction", status: "pending" });
        expect(await rig.runClaim.readRunningTurnId(rig.threadId)).toBe(c.id);
        const initialBake = (await rig.repos.threads.findById(rig.threadId))?.initialPromptBakeId;
        if (child)
          expect(
            (await rig.repos.executionReports.findByExecution(rig.threadId, c.id))?.executionTurnId,
          ).toBe(c.id);
        const result = await run.execute();
        expect(result.status).toBe("complete");
        const turns = await rig.repos.turns.listByThread(rig.threadId);
        expect(
          turns
            .filter((turn) => turn.role !== "system")
            .slice(-3)
            .map((turn) => [turn.role, turn.status]),
        ).toEqual([
          ["user", "complete"],
          ["compaction", "complete"],
          ["assistant", "complete"],
        ]);
        expect((await rig.repos.turns.findById(c.id))?.promptBakeId).toBe(initialBake);
        expect(rig.summarizer.calls).toHaveLength(1);
        const thread = await rig.repos.threads.findById(rig.threadId);
        if (!thread) throw new Error("Missing thread");
        const rebuilt = await assembleNextTurnContext({
          promptHintsFor: () => [],
          compactionPolicyFor: rig.deps.compactionPolicyFor,
          thread,
          turns: turns.slice(0, -1),
          blocks: (await rig.repos.blocks.listByThread(rig.threadId)).filter(
            (block) => block.turnId !== turns.at(-1)?.id,
          ),
          agentRevisions: rig.deps.agentRevisions,
          agentCatalog: {
            followRemovedModel: async (_userId, _projectId, _thread, bound) => bound,
          },
          threads: rig.repos.threads,
          toolRegistry: rig.deps.toolRegistry,
          baseTools: [],
          gateway: rig.deps.gateway,
          promptBakes: rig.repos.promptBakes,
          workContext: rig.deps.workContext,
        });
        expect(promptBytes(rig.gateway.requests[0])).toBe(promptBytes(rebuilt.generateRequest));
        expect(await rig.repos.modelResponses.listByTurn(turns[turns.length - 1].id)).toMatchObject(
          [{ requestMessageCount: rig.gateway.requests[0].messages.length }],
        );
      },
    );

    it.each([
      { compaction: true, remote: false, successor: false },
      { compaction: true, remote: true, successor: true },
      { compaction: false, remote: true, successor: false },
    ])(
      "stops across a committed successor window ($compaction, $remote, $successor)",
      async ({ compaction, remote, successor }) => {
        const rig = await fixture({ history: compaction ? undefined : "brief history" });
        const canceller = remote
          ? createOrchestrator({ ...rig.deps, runClaim: createDrizzleRunClaim(db) })
          : rig.orchestrator;
        const split = rig.delivery.advanceBoundary;
        let cancelled = false;
        let cancelResult: string | undefined;
        rig.delivery.advanceBoundary = (async (
          input: DeliveryBoundary<unknown> | RunStartBoundary<unknown>,
        ) => {
          if (input.currentTurn === null) return split(input);
          const result = await split(input);
          if (result.split && !cancelled) {
            cancelled = true;
            expect(await rig.runClaim.readRunningTurnId(rig.threadId)).toBe(result.next.id);
            cancelResult = await canceller.cancel(
              rig.threadId,
              successor ? result.next.id : input.currentTurn.id,
            );
          }
          return result;
        }) as typeof split;
        const run = await rig.orchestrator.prepare({
          threadId: rig.threadId,
          tools: [],
          userText: "Continue.",
        });
        if (!compaction) await rig.send(rig.threadId, "Split now.");
        expect((await run.execute()).status).toBe("cancelled");
        expect(cancelled).toBe(true);
        expect(cancelResult).toBe("cancelled");
        expect((await rig.repos.turns.listByThread(rig.threadId)).at(-1)?.status).toBe("cancelled");
        expect(await rig.orchestrator.cancel(rig.threadId, run.executionTurnId)).toBe(
          "already_finished",
        );
      },
    );

    it("does not mistake an internal tool AbortError for a requested stop", async () => {
      const gateway = scriptedGateway({
        results: [
          {
            content: [
              { type: "tool_use", toolCallId: "internal-abort", toolName: "ls", input: {} },
            ],
            toolCalls: [],
            finishReason: "tool_use",
            usage: { inputTokens: 10, outputTokens: 10 },
            model: "gpt-5.6-luna",
            provider: "openai",
          },
        ],
      });
      const rig = await fixture({ history: "brief history", gateway });
      const abort = async () => {
        throw new DOMException("internal timeout", "AbortError");
      };
      rig.deps.toolRegistry.register({
        source: "core",
        definition: {
          type: "function",
          name: "ls",
          description: "List",
          inputSchema: { type: "object", properties: {} },
        },
        input: z.object({}),
        execution: { type: "server", handler: abort },
      });
      rig.deps.toolExecutor.executeTool = abort;
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: rig.deps.toolRegistry.getDefinitions(),
        userText: "Continue.",
      });
      expect((await run.execute()).status).toBe("error");
      expect((await rig.repos.turns.findById(run.executionTurnId))?.status).toBe("error");
    });

    it("compacts prior history and lets the model decide even when our estimate exceeds hardFit, billing at provider usage", async () => {
      const gateway = scriptedGateway({
        onStream: async () => undefined,
      });
      const originalStream = gateway.stream;
      gateway.stream = async function* (request) {
        for await (const event of originalStream(request)) {
          if (event.type === "end") {
            yield {
              type: "end",
              result: {
                ...event.result,
                usage: { inputTokens: 300_000, outputTokens: 1_000 },
              },
            };
          } else {
            yield event;
          }
        }
      };
      const rig = await fixture({ gateway });
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "too big ".repeat(50_000),
      });
      const result = await run.execute();
      expect(result.status).toBe("complete");
      const turns = await rig.repos.turns.listByThread(rig.threadId);
      expect(turns.some((turn) => turn.role === "compaction" && turn.status === "complete")).toBe(
        true,
      );
      const replyTurn = turns.at(-1);
      expect(replyTurn?.role).toBe("assistant");
      const responses = await rig.repos.modelResponses.listByTurn(replyTurn?.id as never);
      expect(responses).toHaveLength(1);
      expect(responses[0].inputTokens).toBe(300_000);
      expect(responses[0].outputTokens).toBe(1_000);
      expect(BigInt(responses[0].millicredits ?? "0")).toBeGreaterThan(0n);
      expect(await rig.inbox.selectPending(rig.threadId)).toEqual([]);
    });

    it("lands an un-compactable pinned request rejected by the provider as a failed reply without C", async () => {
      const gateway = scriptedGateway();
      gateway.stream = async function* () {
        yield {
          type: "error",
          code: "context_overflow",
          message: "Provider window exceeded",
          retryable: false,
        };
      };
      const rig = await fixture({ empty: true, gateway });
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "too big ".repeat(50_000),
      });
      expect((await run.execute()).status).toBe("error");
      const turns = await rig.repos.turns.listByThread(rig.threadId);
      expect(turns.some((turn) => turn.role === "compaction")).toBe(false);
      expect(turns.at(-1)?.error).toBe("This response failed.");
      const journal = await db
        .select({ eventType: schema.eventJournal.eventType, payload: schema.eventJournal.payload })
        .from(schema.eventJournal);
      expect(journal).toContainEqual({
        eventType: "turn.error",
        payload: expect.objectContaining({
          error: expect.objectContaining({
            message: "This message is too long for this chat's model.",
            details: expect.objectContaining({ reason: "context_too_large" }),
          }),
        }),
      });
      expect(await rig.inbox.selectPending(rig.threadId)).toEqual([]);
    });

    it("lands a failed rebake as a failed C and generic reply", async () => {
      let rig: Awaited<ReturnType<typeof fixture>>;
      const summarizer = scriptedSummarizer(async () => {
        rig.deps.workContext.readBinding = async () => {
          throw new Error("Work context database unavailable");
        };
        return {
          kind: "complete",
          text: "Usable summary.",
          model: "summary-model",
          modelResponses: [],
        };
      });
      rig = await fixture({ summarizer });
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      expect((await run.execute()).status).toBe("error");
      const tail = (await rig.repos.turns.listByThread(rig.threadId)).slice(-2);
      expect(tail.map((turn) => [turn.role, turn.status])).toEqual([
        ["compaction", "error"],
        ["assistant", "error"],
      ]);
      expect(tail[1].error).toBe("This response failed.");
      expect(await rig.inbox.selectPending(rig.threadId)).toEqual([]);
    });

    it("retries a failed automatic compaction with a fresh C and the client's reply ID", async () => {
      const summarizer = scriptedSummarizer(async (_input, call) =>
        call === 1
          ? { kind: "failed", error: new Error("summary unavailable"), modelResponses: [] }
          : {
              kind: "complete",
              text: "Recovered summary.",
              model: "summary-model",
              modelResponses: [],
            },
      );
      const rig = await fixture({ summarizer });
      await rig.delivery.enqueue({
        threadId: rig.threadId,
        intent: "message",
        provenance: { kind: "writer", actorId: rig.ids.user },
        body: { kind: "text", text: "An earlier question." },
        idempotencyKey: "earlier-question",
      });
      const original = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue after the failed summary.",
      });
      expect((await original.execute()).status).toBe("error");
      await processDetachedWork.drain();
      const failedReply = await turnGraph(rig.repos.turns).latest(rig.threadId);
      expect(failedReply).toMatchObject({ role: "assistant", status: "error" });
      if (!failedReply) throw new Error("Failed automatic compaction reply was not persisted");

      const replyTurnId = crypto.randomUUID();
      const retry = await rig.orchestrator.retryReply({
        threadId: rig.threadId,
        failedTurnId: failedReply.id as never,
        replyTurnId: replyTurnId as never,
      });
      expect(retry).toMatchObject({ created: true, turn: { id: replyTurnId, status: "pending" } });
      await processDetachedWork.drain();

      const turns = await rig.repos.turns.listByThread(rig.threadId);
      const compactions = turns.filter((turn) => turn.role === "compaction");
      const retriedReply = await rig.repos.turns.findById(replyTurnId as never);
      expect(compactions).toHaveLength(2);
      expect(compactions[1]).toMatchObject({ status: "complete" });
      expect(failedReply.reservedForUserTurnIds).toHaveLength(2);
      expect(CompactionMetadataCodec.parse(compactions[1]?.metadata).pinnedRequestTurnIds).toEqual(
        expect.arrayContaining(failedReply.reservedForUserTurnIds),
      );
      expect(compactions[1]?.id).not.toBe(replyTurnId);
      const failedCompaction = compactions[0];
      expect(failedCompaction?.error).toEqual(expect.any(String));
      expect(summarizer.calls.length).toBeGreaterThan(1);
      for (const input of summarizer.calls)
        for (const copy of [failedCompaction?.error, failedReply.error])
          if (copy) expect(JSON.stringify(input)).not.toContain(copy);
      const workspaceAfterRetry = turns.find(
        (turn) => turn.role === "system" && turn.prevTurnId === compactions[1]?.id,
      );
      expect(retriedReply).toMatchObject({
        id: replyTurnId,
        role: "assistant",
        status: "complete",
        prevTurnId: workspaceAfterRetry?.id ?? compactions[1]?.id,
      });
      await expect(
        rig.orchestrator.retryReply({
          threadId: rig.threadId,
          failedTurnId: failedReply.id as never,
          replyTurnId: replyTurnId as never,
        }),
      ).resolves.toMatchObject({ created: false, turn: { id: replyTurnId } });
      expect(await rig.delivery.selectPending(rig.threadId)).toEqual([]);
      expect((await rig.runClaim.read(rig.threadId)).kind).toBe("asleep");
    });

    it("records shutdown during compaction as a recovery interruption", async () => {
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      const summarizer = scriptedSummarizer(async ({ signal }) => {
        markStarted();
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "cancelled", modelResponses: [] };
      });
      const rig = await fixture({ summarizer });
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Interrupt this summary during shutdown.",
      });
      const execution = run.execute();
      await started;
      rig.orchestrator.beginShutdown();
      await expect(execution).resolves.toMatchObject({ status: "error" });

      expect(await rig.repos.turns.findById(run.executionTurnId)).toMatchObject({
        role: "compaction",
        status: "error",
        error: "This conversation couldn't be compacted. Try again.",
        metadata: { reason: "interrupted", phase: "recovery" },
      });
    });

    it("keeps C complete when late messages exceed the model window", async () => {
      let rig: Awaited<ReturnType<typeof fixture>>;
      const gateway = scriptedGateway();
      gateway.stream = async function* () {
        yield {
          type: "error",
          code: "context_overflow",
          message: "Provider window exceeded",
          retryable: false,
        };
      };
      const summarizer = scriptedSummarizer(async ({ owner: { turnId } }) => {
        await rig.send(rig.threadId, "Late long paste. ".repeat(50_000));
        await rig.send(rig.threadId, "A second late direction.");
        return {
          kind: "complete",
          text: "Usable summary.",
          model: "summary-model",
          modelResponses: [
            {
              id: crypto.randomUUID(),
              turnId,
              sequence: 0,
              provider: "openai",
              model: "gpt-5.6-luna",
              inputTokens: 100,
              outputTokens: 10,
              millicredits: "1",
              requestMessageCount: 2,
              predictedCacheState: "cold",
              predictedCacheReason: "summary_transcript",
            },
          ],
        };
      });
      rig = await fixture({ summarizer, gateway });
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      expect((await run.execute()).status).toBe("error");
      const tail = (await rig.repos.turns.listByThread(rig.threadId))
        .filter((turn) => turn.role !== "system")
        .slice(-5);
      expect(tail.map((turn) => [turn.role, turn.status])).toEqual([
        ["compaction", "complete"],
        ["user", "complete"],
        ["user", "complete"],
        ["assistant", "complete"],
        ["assistant", "error"],
      ]);
      expect(tail[0]).toMatchObject({
        status: "complete",
        promptBakeId: expect.any(String),
        error: null,
        metadata: { trigger: "auto" },
      });
      expect(tail[0].metadata).not.toHaveProperty("phase");
      expect(tail[0].metadata).not.toHaveProperty("reason");
      expect(CompactionMetadataCodec.safeParse(tail[0].metadata).success).toBe(true);
      expect(await rig.repos.blocks.listByTurn(tail[3].id)).toEqual([]);
      expect(tail[4].error).toBe("This response failed.");
      expect(tail[4].prevTurnId).toBe(tail[3].id);
      expect(await rig.inbox.selectPending(rig.threadId)).toEqual([]);
      const rows = await rig.repos.modelResponses.listByTurn(tail[0].id);
      expect(rows).toHaveLength(1);
      expect(BigInt(rows[0].millicredits ?? "0")).toBeGreaterThan(0n);
      const events = await db
        .select({ payload: schema.eventJournal.payload })
        .from(schema.eventJournal);
      expect(JSON.stringify(events)).toContain('"reason":"context_too_large"');
    });

    it("compacts at close with a pending writer message, completing A before C and B", async () => {
      let rig: Awaited<ReturnType<typeof fixture>>;
      const gateway = scriptedGateway({
        onStream: async (call) => {
          if (call === 1) await rig.send(rig.threadId, "A new direction.");
        },
      });
      rig = await fixture({ history: "brief context", gateway });
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      expect((await run.execute()).status).toBe("complete");
      const tail = (await rig.repos.turns.listByThread(rig.threadId))
        .filter((turn) => turn.role !== "system")
        .slice(-4);
      expect(tail.map((turn) => [turn.role, turn.status])).toEqual([
        ["assistant", "complete"],
        ["user", "complete"],
        ["compaction", "complete"],
        ["assistant", "complete"],
      ]);
      expect(rig.summarizer.calls).toHaveLength(1);
      const rows = await db
        .select({
          id: schema.turns.id,
          executionId: schema.turns.executionId,
          reservedFor: schema.turns.reservedForUserTurnIds,
        })
        .from(schema.turns)
        .where(inArray(schema.turns.id, [tail[0]?.id, tail[2]?.id, tail[3]?.id] as never[]));
      const byId = new Map(rows.map((row) => [row.id, row]));
      expect(
        [tail[0], tail[2], tail[3]].map((turn) => byId.get(turn?.id as never)?.executionId),
      ).toEqual([run.executionId, run.executionId, run.executionId]);
      expect(byId.get(tail[3]?.id as never)?.reservedFor).toEqual([tail[1]?.id]);
      const [delivered] = await db
        .select({ byTurnId: schema.threadInboxMessages.deliveredByTurnId })
        .from(schema.threadInboxMessages)
        .where(eq(schema.threadInboxMessages.id, tail[1]?.id as never));
      expect(delivered?.byTurnId).toBe(tail[3]?.id);
    });

    it("ends the execution in the commit that lands a failed compaction successor", async () => {
      const rig = await fixture();
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      const split = rig.delivery.advanceBoundary;
      let landed: { open: string | null; successor: string | undefined } | null = null;
      rig.delivery.advanceBoundary = (async (
        input: DeliveryBoundary<unknown> | RunStartBoundary<unknown>,
      ) => {
        if (input.currentTurn === null) return split(input);
        if (input.current.kind !== "placeholder") return split(input);
        const result = await split({
          ...input,
          prepareNextContext: async () => {
            throw new Error("successor context read unavailable");
          },
        });
        landed = {
          open: await rig.runClaim.readOpenExecutionId(rig.threadId),
          successor: (await rig.repos.turns.findById(result.next.id as never))?.status,
        };
        return result;
      }) as typeof split;
      expect(await run.execute()).toMatchObject({ status: "error" });
      expect(landed).toEqual({ open: null, successor: "error" });
      const tail = (await rig.repos.turns.listByThread(rig.threadId)).slice(-2);
      expect(tail.map((turn) => [turn.role, turn.status, turn.executionId])).toEqual([
        ["compaction", "complete", run.executionId],
        ["assistant", "error", run.executionId],
      ]);
      await expect(processDetachedWork.drain(1_000)).resolves.toBe(true);
    });

    it("retries successor preparation under the lock on the third attempt without resummarizing", async () => {
      const { currentDrizzleDb } = await import("../../../shared/drizzle-transaction.js");
      const rig = await fixture();
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      const read = rig.deps.workContext.readBinding;
      let attempts = 0;
      const locked: boolean[] = [];
      rig.deps.workContext.readBinding = async (...args) => {
        attempts++;
        locked.push(currentDrizzleDb(db) !== db);
        if (attempts < 3) await rig.send(rig.threadId, `moved leaf ${attempts}`);
        return read(...args);
      };
      expect((await run.execute()).status).toBe("complete");
      expect(attempts).toBe(3);
      expect(locked).toEqual([false, false, true]);
      expect(rig.summarizer.calls).toHaveLength(1);
      const tail = (await rig.repos.turns.listByThread(rig.threadId))
        .filter((turn) => turn.role !== "system")
        .slice(-4);
      expect(tail.map((turn) => turn.role)).toEqual(["compaction", "user", "user", "assistant"]);
      const blocks = await rig.repos.blocks.listByThread(rig.threadId);
      expect(
        tail.slice(1, 3).map((turn) => blocks.find((block) => block.turnId === turn.id)?.content),
      ).toEqual(["moved leaf 1", "moved leaf 2"]);
      const request = JSON.stringify(rig.gateway.requests[0].messages);
      expect(request.indexOf("moved leaf 1")).toBeLessThan(request.indexOf("moved leaf 2"));
      for (const text of ["moved leaf 1", "moved leaf 2"])
        expect(request.split(text)).toHaveLength(2);
      expect(await rig.inbox.selectPending(rig.threadId)).toEqual([]);
    });
    it.each([true])(
      "cancels C, settles its response, and wakes the late message (child=%s)",
      async (child) => {
        let rig: Awaited<ReturnType<typeof fixture>>;
        let lateId = "";
        const summarizer = scriptedSummarizer(async ({ owner: { turnId }, signal }) => {
          expect(rig.orchestrator.getRunningTurn(rig.threadId)).toMatchObject({
            turnId,
            kind: "compaction",
          });
          const admission = await rig.send(rig.threadId, "Run after cancellation.");
          lateId = admission.userTurnId;
          rig.setThreshold(undefined);
          await rig.orchestrator.cancel(rig.threadId, turnId);
          expect(signal.aborted).toBe(true);
          return {
            kind: "cancelled",
            modelResponses: [
              {
                id: crypto.randomUUID(),
                turnId,
                sequence: 0,
                provider: "openai",
                model: "gpt-5.6-luna",
                inputTokens: 100,
                outputTokens: 10,
                millicredits: "1",
                requestMessageCount: 7,
                priceSource: "unknown",
                predictedCacheState: "cold",
                predictedCacheReason: "summary_transcript",
              },
            ],
          };
        });
        rig = await fixture({ summarizer, child });
        const run = await rig.orchestrator.prepare({
          threadId: rig.threadId,
          tools: [],
          userText: "Continue.",
        });
        expect((await run.execute()).status).toBe("cancelled");
        const c = await rig.repos.turns.findById(run.executionTurnId);
        expect(c?.status).toBe("cancelled");
        expect(await rig.repos.modelResponses.listByTurn(run.executionTurnId)).toMatchObject([
          { requestMessageCount: 7 },
        ]);
        const rows = await rig.repos.modelResponses.listByTurn(run.executionTurnId);
        expect(BigInt(rows[0].millicredits ?? "0")).toBeGreaterThan(0n);
        if (child)
          expect(
            await rig.repos.executionReports.findByExecution(rig.threadId, run.executionTurnId),
          ).toMatchObject({ outcome: "cancelled", terminalTurnId: run.executionTurnId });
        await rig.gateway.untilGatewayBoundary();
        const before = rig.summarizer.calls[0].requestInHand;
        if (!before) throw new Error("Missing request in hand");
        expectStablePrefix(before, rig.gateway.requests[0]);
        await expect
          .poll(async () => (await rig.repos.turns.listByThread(rig.threadId)).at(-1)?.status)
          .toBe("complete");
        const turns = (await rig.repos.turns.listByThread(rig.threadId)).filter(
          (turn) => turn.role !== "system",
        );
        expect(turns.slice(-3).map((turn) => turn.id)).toEqual([
          run.executionTurnId,
          lateId,
          turns.at(-1)?.id,
        ]);
        expect(await rig.inbox.selectPending(rig.threadId)).toEqual([]);
      },
    );

    it("compacts inside an assistant tool-group suffix with a byte-stable rebuilt successor", async () => {
      let rig: Awaited<ReturnType<typeof fixture>>;
      const result = (id: string, text: string) => ({
        content: [
          { type: "text" as const, text },
          {
            type: "tool_use" as const,
            toolCallId: id,
            toolName: "unavailable_probe_tool",
            input: {},
          },
        ],
        toolCalls: [],
        finishReason: "tool_use" as const,
        usage: { inputTokens: 10000, outputTokens: 10 },
        model: "gpt-5.6-luna",
        provider: "openai",
      });
      const summarizer = scriptedSummarizer(async ({ owner: { turnId } }) => {
        expect(await rig.runClaim.readRunningTurnId(rig.threadId)).toBe(turnId);
        expect(await rig.runClaim.read(rig.threadId)).toMatchObject({
          kind: "awake",
          phase: "compacting",
        });
        expect(rig.orchestrator.getRunningTurn(rig.threadId)).toMatchObject({
          turnId,
          kind: "compaction",
        });
        return {
          kind: "complete",
          text: 'The earlier scene is complete.\n\n## Documents to keep open\n- {"path":"kb/notes"}\n- {"path":"manuscript/never-shown"}',
          model: "summary-model",
          modelResponses: [],
        };
      });
      const gateway = scriptedGateway({
        results: [
          result("first-tool", "Earlier scene. ".repeat(1000)),
          result("last-tool", "Latest group."),
          {
            ...result("successor-tool", "Next group."),
            usage: { inputTokens: 100, outputTokens: 10 },
          },
        ],
        onStream: async (call) => {
          if (call === 1) rig.setThreshold(undefined);
          if (call === 2) rig.setThreshold(5000);
          if (call === 3) {
            const latest = (await rig.repos.turns.listByThread(rig.threadId)).at(-1);
            expect(latest?.role).toBe("assistant");
            expect(await rig.runClaim.readRunningTurnId(rig.threadId)).toBe(latest?.id);
            expect(rig.orchestrator.getRunningTurn(rig.threadId)?.kind).toBe("assistant");
          }
        },
      });
      rig = await fixture({ history: "brief history", gateway, summarizer });
      const [historyTurn] = await rig.repos.turns.listByThread(rig.threadId);
      await rig.repos.blocks.create({
        turnId: historyTurn.id,
        blockType: "text",
        sequence: 5,
        status: "complete",
        content: {
          type: "reference",
          kind: "document",
          text: "Notes",
          documentId: "00000000-0000-4000-8000-000000000099",
          uri: "kb/notes",
          read: { result: "OLD NOTES TEXT", revision: "old" },
        },
      });
      rig.deps.referenceReader.read = async () => ({
        result: "RESHOWN NOTES TEXT",
        revision: "new",
        evidence: { shown: [] },
      });
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      expect((await run.execute()).status).toBe("complete");
      const turns = await rig.repos.turns.listByThread(rig.threadId);
      const tail = turns.filter((turn) => turn.role !== "system").slice(-3);
      expect(tail.map((turn) => turn.role)).toEqual(["assistant", "compaction", "assistant"]);
      expect(tail[1].metadata).toMatchObject({
        compactedThrough: { turnId: tail[0].id, blockSequence: 2 },
      });
      expect((await rig.repos.blocks.listByTurn(tail[1].id))[0].content).toMatchObject({
        props: {
          excludedTurnCount: 4,
          summary:
            'The earlier scene is complete.\n\n## Documents to keep open\n- {"path":"kb/notes"}',
        },
      });
      expect(rig.summarizer.calls).toHaveLength(1);
      const retainedMessages = rig.summarizer.calls[0].retainedMessages;
      if (!retainedMessages) throw new Error("Missing retained suffix");
      expect(retainedMessages).toEqual([
        { role: "user", content: [{ type: "text", text: "Continue." }] },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Latest group." },
            {
              type: "tool_use",
              toolCallId: "last-tool",
              toolName: "unavailable_probe_tool",
              input: {},
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "last-tool",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    error: "permission_denied",
                    reason:
                      'This agent has no "unavailable_probe_tool" tool. No tools are advertised.',
                  }),
                },
              ],
              isError: true,
            },
          ],
        },
      ]);
      const coldSource = JSON.stringify(rig.summarizer.calls[0].projection);
      expect(coldSource).not.toContain("Latest group.");
      expect(coldSource).not.toContain("Continue.");
      const request = rig.gateway.requests[2];
      expect(rig.gateway.requests).toHaveLength(4);
      const later = rig.gateway.requests[3];
      expect(later.tools).toEqual(request.tools);
      expect(JSON.stringify(later.messages.slice(0, request.messages.length))).toBe(
        JSON.stringify(request.messages),
      );
      expect(promptBytes(request)).toContain("RESHOWN NOTES TEXT");
      expect(promptBytes(later)).toContain("RESHOWN NOTES TEXT");
      const thread = await rig.repos.threads.findById(rig.threadId);
      if (!thread) throw new Error("Missing thread");
      const rebuilt = await assembleNextTurnContext({
        promptHintsFor: () => [],
        compactionPolicyFor: rig.deps.compactionPolicyFor,
        thread,
        turns: turns.slice(0, -1),
        blocks: (await rig.repos.blocks.listByThread(rig.threadId)).filter(
          (block) => block.turnId !== tail[2].id,
        ),
        agentRevisions: rig.deps.agentRevisions,
        agentCatalog: { followRemovedModel: async (_userId, _projectId, _thread, bound) => bound },
        threads: rig.repos.threads,
        toolRegistry: rig.deps.toolRegistry,
        baseTools: [],
        gateway: rig.deps.gateway,
        promptBakes: rig.repos.promptBakes,
        workContext: rig.deps.workContext,
      });
      expect(promptBytes(request)).toBe(promptBytes(rebuilt.generateRequest));
    });

    it("stores the priced summary when Stop races the live failure landing", async () => {
      const summarizer = scriptedSummarizer(async ({ owner: { turnId } }) => ({
        kind: "complete",
        text: "Summary.",
        model: "gpt-5.6-luna",
        modelResponses: [
          {
            id: crypto.randomUUID(),
            turnId,
            sequence: 0,
            provider: "openai",
            model: "gpt-5.6-luna",
            inputTokens: 100,
            outputTokens: 10,
            millicredits: "1",
            requestMessageCount: 7,
            predictedCacheState: "cold",
            predictedCacheReason: "summary_transcript",
          },
        ],
      }));
      const rig = await fixture({ summarizer });
      const split = rig.delivery.advanceBoundary;
      let first = true;
      rig.delivery.advanceBoundary = (async (
        input: DeliveryBoundary<unknown> | RunStartBoundary<unknown>,
      ) => {
        if (input.currentTurn === null) return split(input);
        if (first) {
          first = false;
          throw new Error("successor commit failed");
        }
        await rig.orchestrator.cancel(rig.threadId, input.currentTurn.id);
        rig.orchestrator.beginShutdown();
        return split(input);
      }) as typeof split;
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      expect((await run.execute()).status).toBe("cancelled");
      expect(await rig.repos.turns.findById(run.executionTurnId)).toMatchObject({
        status: "cancelled",
      });
      const rows = await rig.repos.modelResponses.listByTurn(run.executionTurnId);
      expect(rows).toHaveLength(1);
      expect(BigInt(rows[0].millicredits ?? "0")).toBeGreaterThan(0n);
      expect(await rig.inbox.selectPending(rig.threadId)).toHaveLength(1);
      await expect(processDetachedWork.drain(1_000)).resolves.toBe(true);
    });

    it.each([false, true])(
      "leaves C pending without publishing the priced rows if failure landing fails (lease read fails=%s)",
      async (readFails) => {
        const responseId = crypto.randomUUID();
        const summarizer = scriptedSummarizer(async ({ owner: { turnId } }) => ({
          kind: "complete",
          text: "Summary.",
          model: "gpt-5.6-luna",
          modelResponses: [
            {
              id: responseId,
              turnId,
              sequence: 0,
              provider: "openai",
              model: "gpt-5.6-luna",
              inputTokens: 100,
              outputTokens: 10,
              millicredits: "1",
              requestMessageCount: 7,
              predictedCacheState: "cold",
              predictedCacheReason: "summary_transcript",
            },
          ],
        }));
        const rig = await fixture({ summarizer });
        let commits = 0;
        const split = rig.delivery.advanceBoundary;
        rig.delivery.advanceBoundary = (async (
          input: DeliveryBoundary<unknown> | RunStartBoundary<unknown>,
        ) => {
          if (input.currentTurn === null) return split(input);
          commits++;
          if (commits === 2) {
            rig.deps.shutdown.started = true;
          }
          throw new Error("database unavailable");
        }) as typeof split;
        const read = rig.runClaim.read;
        rig.runClaim.read = async (threadId) => {
          if (readFails && commits === 2) throw new Error("lease read unavailable");
          return read(threadId);
        };
        const run = await rig.orchestrator.prepare({
          threadId: rig.threadId,
          tools: [],
          userText: "Continue.",
        });
        expect((await run.execute()).status).toBe("failed");
        await expect(processDetachedWork.drain(1_000)).resolves.toBe(true);
        expect(await rig.repos.turns.findById(run.executionTurnId)).toMatchObject({
          role: "compaction",
          status: "pending",
          promptBakeId: null,
        });
        expect(await rig.repos.modelResponses.listByTurn(run.executionTurnId)).toEqual([]);
        const debits = await db.select().from(schema.creditTransactions);
        expect(debits.some((row) => row.usageEventId === responseId)).toBe(false);
        expect(await rig.inbox.selectPending(rig.threadId)).toHaveLength(1);
        expect(rig.summarizer.calls).toHaveLength(1);
      },
    );

    it("rolls back consumed notices with the successor, then settles the summary on failed C", async () => {
      const port = createDrizzleNoticePort(db);
      let armed = false;
      let observedElisions: unknown;
      const notices = {
        ...port,
        async consume(ids: readonly number[]) {
          await port.consume(ids);
          if (armed && ids.length) {
            const turns = await rig.repos.turns.listByThread(rig.threadId);
            observedElisions = (
              turns.find((turn) => turn.role === "compaction")?.metadata as JsonObject
            )?.elisions;
            throw new Error("successor notice commit failed");
          }
        },
      };
      let rig: Awaited<ReturnType<typeof fixture>>;
      const summarizer = scriptedSummarizer(async ({ owner: { turnId } }) => {
        await port.record({
          kind: "undo",
          scope: { kind: "thread", threadId: rig.threadId },
          message: "Refresh context.",
          data: { documentIds: ["chapter-1"], documentNames: ["chapter-1"] },
        });
        await rig.send(rig.threadId, "late writer before commit failure");
        armed = true;
        return {
          kind: "complete",
          text: "Earlier context.",
          model: "summary-model",
          modelResponses: [
            {
              id: crypto.randomUUID(),
              turnId,
              sequence: 0,
              provider: "openai",
              model: "gpt-5.6-luna",
              inputTokens: 100,
              outputTokens: 10,
              millicredits: "1",
              requestMessageCount: 7,
              priceSource: "unknown",
              predictedCacheState: "cold",
              predictedCacheReason: "summary_transcript",
            },
          ],
        };
      });
      rig = await fixture({ summarizer, notices });
      await documentTail(rig);
      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      expect((await run.execute()).status).toBe("error");
      const c = await rig.repos.turns.findById(run.executionTurnId);
      expect(c).toMatchObject({ status: "error", promptBakeId: null });
      expect((c!.metadata as JsonObject).elisions).toBeUndefined();
      expect(observedElisions).toHaveLength(1);
      expect(await port.peek(rig.threadId)).toHaveLength(1);
      expect(await rig.repos.modelResponses.listByTurn(run.executionTurnId)).toMatchObject([
        { requestMessageCount: 7 },
      ]);
      const tail = (await rig.repos.turns.listByThread(rig.threadId)).slice(-3);
      expect(tail.map((turn) => [turn.role, turn.status])).toEqual([
        ["compaction", "error"],
        ["user", "complete"],
        ["assistant", "error"],
      ]);
      expect(tail[2].error).toBe("This response failed.");
      expect(await rig.inbox.selectPending(rig.threadId)).toEqual([]);
      expect(rig.summarizer.calls).toHaveLength(1);
    });

    it("includes every cold segment response in a child report's cost", async () => {
      const rig = await fixture({ child: true, history: "short history ".repeat(100) });
      const model = {
        id: "gpt-5.6-luna",
        provider: "openai",
        tokenizer: "o200k" as const,
        displayName: "Fixture",
        contextWindow: 6_000,
        maxOutputTokens: 100,
        promptCache: { kind: "automatic" as const, shortTtlSeconds: 60, longTtlSeconds: 60 },
        reasoning: { efforts: ["low", "medium", "high", "max"] as const },
        wire: "openai" as const,
        inputModalities: ["text" as const],
      };
      rig.deps.gateway.listModels = () => [model];
      const originalStream = rig.rawGateway.stream.bind(rig.deps.gateway);
      const requests: GenerateRequest[] = [];
      let summaryCalls = 0;
      rig.rawGateway.stream = async function* (request) {
        requests.push(request);
        const isSummary = request.messages.some((message) =>
          message.content.some(
            (part) => part.type === "text" && part.text.includes("Summarize this conversation"),
          ),
        );
        if (!isSummary) {
          yield* originalStream(request);
          return;
        }
        summaryCalls++;
        yield {
          type: "end",
          result: {
            content: [{ type: "text", text: `Cold segment ${summaryCalls} summary.` }],
            toolCalls: [],
            finishReason: "end_turn",
            usage: { inputTokens: 100, outputTokens: 10 },
            model: model.id,
            provider: model.provider,
          },
        };
      };
      rig.deps.summarizer = createConversationSummarizer({
        keepOpenInstructions: keepOpenInstructions(numberedView),
        gateway: rig.deps.gateway,
        modelCall: rig.deps.modelCall,
        eventSink: rig.deps.eventSink,
        prefixCacheStateFor: async () => ({ state: "cold", reason: "ttl_expired" }),
        modelRequestDebug: rig.deps.modelRequestDebug,
        toolRegistry: rig.deps.toolRegistry,
        compactionPolicyFor: rig.deps.compactionPolicyFor,
        config: { model: model.id },
      });

      let previousTurnId = (await rig.repos.turns.listByThread(rig.threadId)).at(-1)?.id;
      for (let index = 0; index < 6; index++) {
        const turn = await rig.repos.turns.create({
          threadId: rig.threadId,
          prevTurnId: previousTurnId,
          role: index % 2 === 0 ? "user" : "assistant",
          origin: index % 2 === 0 ? "writer" : "assistant",
          status: "complete",
        });
        await rig.repos.blocks.create({
          turnId: turn.id,
          blockType: "text",
          sequence: 0,
          content: `Chapter clue ${index}. ${"distinctive lore ".repeat(500)}`,
          textContent: `Chapter clue ${index}. ${"distinctive lore ".repeat(500)}`,
          status: "complete",
        });
        previousTurnId = turn.id;
      }

      const run = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [],
        userText: "Continue.",
      });
      const outcome = await run.execute();
      expect(outcome.status).toBe("complete");
      expect(summaryCalls).toBeGreaterThanOrEqual(3);

      const compaction = (await rig.repos.turns.listByThread(rig.threadId)).find(
        (turn) => turn.role === "compaction",
      );
      expect(compaction).toBeDefined();
      if (!compaction) throw new Error("Missing compaction turn");
      const summaryRows = await rig.repos.modelResponses.listByTurn(compaction.id);
      expect(summaryRows).toHaveLength(summaryCalls);
      expect(
        summaryRows.every(
          (row) =>
            row.predictedCacheState === "cold" && row.predictedCacheReason === "summary_transcript",
        ),
      ).toBe(true);

      const report = await rig.repos.executionReports.findByExecution(
        rig.threadId,
        run.executionTurnId,
      );
      const allRows = await rig.repos.modelResponses.listByThread(rig.threadId);
      expect(report?.costMillicredits).toBe(
        allRows.reduce((sum, row) => sum + Number(row.millicredits ?? "0"), 0),
      );
      const debits = await db.select().from(schema.creditTransactions);
      for (const row of summaryRows) {
        expect(BigInt(row.millicredits ?? "0")).toBeGreaterThan(0n);
        expect(debits.filter((debit) => debit.usageEventId === row.id)).toHaveLength(1);
      }
      expect(requests.length).toBeGreaterThan(summaryCalls);
      rig.orchestrator.beginShutdown();
      const drained = await processDetachedWork.drain(2_000);
      expect({ drained, pendingTasks: processDetachedWork.pendingTasks }).toEqual({
        drained: true,
        pendingTasks: [],
      });
    });

    it.each([true])(
      "orders writer and agent arrivals after C and lands the reply below both (failure=%s)",
      async (failure) => {
        let rig: Awaited<ReturnType<typeof fixture>>;
        let writerId = "";
        let agentId = "";
        const summarizer = scriptedSummarizer(async ({ owner: { turnId } }) => {
          expect(await rig.runClaim.readRunningTurnId(rig.threadId)).toBe(turnId);
          expect(await rig.runClaim.read(rig.threadId)).toMatchObject({ phase: "compacting" });
          writerId = (await rig.send(rig.threadId, "late writer")).userTurnId;
          agentId = (
            await rig.delivery.enqueue({
              threadId: rig.threadId,
              intent: "message",
              provenance: { kind: "agent", threadId: rig.ids.child },
              body: { kind: "text", text: "late agent" },
              idempotencyKey: "late-agent",
            })
          ).id;
          const modelResponses = [
            {
              id: crypto.randomUUID(),
              turnId,
              sequence: 0,
              provider: "openai",
              model: "gpt-5.6-luna",
              inputTokens: 100,
              outputTokens: 10,
              millicredits: "1",
              requestMessageCount: 7,
              priceSource: "unknown" as const,
              predictedCacheState: "cold" as const,
              predictedCacheReason: "summary_transcript" as const,
            },
          ];
          return failure
            ? { kind: "failed", error: new Error("summary failed"), modelResponses }
            : {
                kind: "complete",
                text: "Earlier context.",
                model: "summary-model",
                modelResponses,
              };
        });
        rig = await fixture({ summarizer });
        const run = await rig.orchestrator.prepare({
          threadId: rig.threadId,
          tools: [],
          userText: "Continue.",
        });
        expect((await run.execute()).status).toBe(failure ? "error" : "complete");
        const tail = (await rig.repos.turns.listByThread(rig.threadId)).slice(-4);
        expect(tail.map((turn) => turn.role)).toEqual(["compaction", "user", "user", "assistant"]);
        expect(tail.slice(1, 3).map((turn) => turn.id)).toEqual([writerId, agentId]);
        expect(tail[0].status).toBe(failure ? "error" : "complete");
        expect(await rig.repos.modelResponses.listByTurn(tail[0].id)).toMatchObject([
          {
            requestMessageCount: 7,
            predictedCacheState: "cold",
            predictedCacheReason: "summary_transcript",
          },
        ]);
        const rows = await rig.repos.modelResponses.listByTurn(tail[0].id);
        expect(BigInt(rows[0].millicredits ?? "0")).toBeGreaterThan(0n);
        expect(await rig.inbox.selectPending(rig.threadId)).toEqual([]);
        const before = rig.summarizer.calls[0].requestInHand;
        if (!before) throw new Error("Missing request in hand");
        if (failure) {
          rig.setThreshold(undefined);
          const next = await rig.orchestrator.prepare({
            threadId: rig.threadId,
            tools: [],
            userText: "Continue after failure.",
          });
          expect((await next.execute()).status).toBe("complete");
          expectStablePrefix(before, rig.gateway.requests[0]);
        } else {
          expect(rig.gateway.requests[0].messages[0]).toEqual(before.messages[0]);
          const text = JSON.stringify(rig.gateway.requests[0].messages);
          expect(text).toContain("Earlier context.");
          expect(text).not.toContain("old history");
          expect(text.indexOf("Continue.")).toBeLessThan(text.indexOf("late writer"));
          expect(text.indexOf("late writer")).toBeLessThan(text.indexOf("late agent"));
          for (const message of ["Continue.", "late writer", "late agent"]) {
            expect(text.split(message)).toHaveLength(2);
          }
          expect(tail.map((turn) => [turn.role, turn.status])).toEqual([
            ["compaction", "complete"],
            ["user", "complete"],
            ["user", "complete"],
            ["assistant", "complete"],
          ]);
          const thread = await rig.repos.threads.findById(rig.threadId);
          if (!thread) throw new Error("Missing thread");
          const rebuilt = await assembleNextTurnContext({
            promptHintsFor: () => [],
            compactionPolicyFor: rig.deps.compactionPolicyFor,
            thread,
            turns: (await rig.repos.turns.listByThread(rig.threadId)).slice(0, -1),
            blocks: (await rig.repos.blocks.listByThread(rig.threadId)).filter(
              (block) => block.turnId !== tail[3].id,
            ),
            agentRevisions: rig.deps.agentRevisions,
            agentCatalog: {
              followRemovedModel: async (_userId, _projectId, _thread, bound) => bound,
            },
            threads: rig.repos.threads,
            toolRegistry: rig.deps.toolRegistry,
            baseTools: [],
            gateway: rig.deps.gateway,
            promptBakes: rig.repos.promptBakes,
            workContext: rig.deps.workContext,
          });
          expect(promptBytes(rig.gateway.requests[0])).toBe(promptBytes(rebuilt.generateRequest));
        }
      },
    );

    it("runs unrestricted tools after the warn hint and compacts eagerly after the reply finishes", async () => {
      const executed: Array<{ name: string; input: unknown }> = [];
      const gateway = scriptedGateway({
        results: [
          {
            content: [{ type: "text", text: "First reply." }],
            toolCalls: [],
            finishReason: "end_turn",
            usage: { inputTokens: 3_100, outputTokens: 20 },
            model: "gpt-5.6-luna",
            provider: "openai",
          },
          {
            content: [
              {
                type: "tool_use",
                toolCallId: "space-write-1",
                toolName: "write",
                input: { path: "canon", content: "The tower fell." },
              },
            ],
            toolCalls: [],
            finishReason: "tool_use",
            usage: { inputTokens: 3_300, outputTokens: 20 },
            model: "gpt-5.6-luna",
            provider: "openai",
          },
          {
            content: [{ type: "text", text: "Saved canon and wrapped up." }],
            toolCalls: [],
            finishReason: "end_turn",
            // Provider reports real inputTokens below warn (3,000) after conservative estimate opened wrap-up;
            // eager post-reply compaction must still run while the prompt cache is hot.
            usage: { inputTokens: 2_400, outputTokens: 20 },
            model: "gpt-5.6-luna",
            provider: "openai",
          },
          {
            content: [{ type: "text", text: "Fresh epoch reply." }],
            toolCalls: [],
            finishReason: "end_turn",
            usage: { inputTokens: 400, outputTokens: 20 },
            model: "gpt-5.6-luna",
            provider: "openai",
          },
        ],
      });
      const rig = await fixture({ history: "brief context", gateway });
      rig.deps.gateway.listModels = () => [
        {
          id: "gpt-5.6-luna",
          provider: "openai",
          tokenizer: "o200k" as const,
          displayName: "Fixture",
          contextWindow: 128_000,
          maxOutputTokens: 2_000,
          promptCache: { kind: "automatic", shortTtlSeconds: 60, longTtlSeconds: 60 },
          reasoning: { efforts: ["low", "medium", "high", "max"] },
          wire: "openai" as const,
          inputModalities: ["text" as const],
        },
      ];
      rig.setPolicy({
        budgetTokens: 6_000,
        outputReserveCeilingTokens: 65_536,
        wrapUpRoomFraction: 0.5,
      });
      const writeTool = {
        type: "function" as const,
        name: "write",
        description: "Write a document",
        inputSchema: { type: "object" },
      };
      rig.deps.toolRegistry.register({
        source: "core",
        definition: writeTool,
        input: z.unknown(),
        execution: {
          type: "server",
          handler: async (input: unknown) => {
            executed.push({ name: "write", input });
            return { ok: true };
          },
        },
      });
      rig.deps.toolExecutor.getDefinitions = () => [writeTool];

      const run1 = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [writeTool],
        userText: "Start the scene.",
      });
      expect((await run1.execute()).status).toBe("complete");
      expect(rig.summarizer.calls).toHaveLength(0);

      const run2 = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [writeTool],
        userText: "Update canon and finish the scene.",
      });
      expect((await run2.execute()).status).toBe("complete");
      expect(executed).toEqual([
        { name: "write", input: { path: "canon", content: "The tower fell." } },
      ]);
      expect(rig.summarizer.calls).toHaveLength(1);
      expect(rig.gateway.requests).toHaveLength(3);
      const turnsAfterRun2 = (await rig.repos.turns.listByThread(rig.threadId)).filter(
        (turn) =>
          !(
            turn.role === "system" &&
            (turn.metadata as { section?: string } | null)?.section === "work_context"
          ),
      );
      expect(turnsAfterRun2.slice(-3).map((turn) => [turn.role, turn.status])).toEqual([
        ["system", "complete"],
        ["assistant", "complete"],
        ["compaction", "complete"],
      ]);
      expect(JSON.stringify(rig.gateway.requests[1].messages)).toContain(
        "nearing its context limit and will be summarized soon",
      );

      const run3 = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [writeTool],
        userText: "Start the next chapter.",
      });
      expect((await run3.execute()).status).toBe("complete");
      expect(rig.summarizer.calls).toHaveLength(1);
      const turnsAfterRun3 = await rig.repos.turns.listByThread(rig.threadId);
      expect(turnsAfterRun3.slice(-2).map((turn) => [turn.role, turn.status])).toEqual([
        ["user", "complete"],
        ["assistant", "complete"],
      ]);
      const freshEpochRequest = JSON.stringify(rig.gateway.requests[3].messages);
      expect(freshEpochRequest).toContain("Saved canon and wrapped up.");
      expect(freshEpochRequest).not.toContain("nearing its context limit");
    });

    it("compacts mid-run when wrap-up tool calls push past compactThresholdTokens", async () => {
      const gateway = scriptedGateway({
        results: [
          {
            content: [{ type: "text", text: "First reply." }],
            toolCalls: [],
            finishReason: "end_turn",
            usage: { inputTokens: 3_100, outputTokens: 20 },
            model: "gpt-5.6-luna",
            provider: "openai",
          },
          {
            content: [
              {
                type: "tool_use",
                toolCallId: "space-write-big",
                toolName: "write",
                input: { path: "canon", content: "Big update." },
              },
            ],
            toolCalls: [],
            finishReason: "tool_use",
            usage: { inputTokens: 4_200, outputTokens: 20 },
            model: "gpt-5.6-luna",
            provider: "openai",
          },
          {
            content: [{ type: "text", text: "Finished after mid-run compaction." }],
            toolCalls: [],
            finishReason: "end_turn",
            usage: { inputTokens: 500, outputTokens: 20 },
            model: "gpt-5.6-luna",
            provider: "openai",
          },
        ],
      });
      const rig = await fixture({ history: "brief context", gateway });
      rig.deps.gateway.listModels = () => [
        {
          id: "gpt-5.6-luna",
          provider: "openai",
          tokenizer: "o200k" as const,
          displayName: "Fixture",
          contextWindow: 128_000,
          maxOutputTokens: 2_000,
          promptCache: { kind: "automatic", shortTtlSeconds: 60, longTtlSeconds: 60 },
          reasoning: { efforts: ["low", "medium", "high", "max"] },
          wire: "openai" as const,
          inputModalities: ["text" as const],
        },
      ];
      rig.setPolicy({
        budgetTokens: 6_000,
        outputReserveCeilingTokens: 65_536,
        wrapUpRoomFraction: 0.5,
      });
      const writeTool = {
        type: "function" as const,
        name: "write",
        description: "Write a document",
        inputSchema: { type: "object" },
      };
      rig.deps.toolRegistry.register({
        source: "core",
        definition: writeTool,
        input: z.unknown(),
        execution: { type: "server", handler: async () => ({ ok: true }) },
      });
      rig.deps.toolExecutor.getDefinitions = () => [writeTool];

      await (
        await rig.orchestrator.prepare({
          threadId: rig.threadId,
          tools: [writeTool],
          userText: "Start.",
        })
      ).execute();

      const run2 = await rig.orchestrator.prepare({
        threadId: rig.threadId,
        tools: [writeTool],
        userText: "Wrap up with a large tool step.",
      });
      expect((await run2.execute()).status).toBe("complete");
      expect(rig.summarizer.calls).toHaveLength(1);
      const postCompactionRequest = JSON.stringify(gateway.requests[2]?.messages);
      expect(postCompactionRequest).toContain(
        "Continue any task in progress directly without recapping the summary or pausing to confirm.",
      );
      expect(postCompactionRequest).not.toContain("nearing its context limit");
      const tail = (await rig.repos.turns.listByThread(rig.threadId))
        .filter(
          (turn) =>
            !(
              turn.role === "system" &&
              (turn.metadata as { section?: string } | null)?.section === "work_context"
            ),
        )
        .slice(-4);
      expect(tail.map((turn) => [turn.role, turn.status])).toEqual([
        ["system", "complete"],
        ["assistant", "complete"],
        ["compaction", "complete"],
        ["assistant", "complete"],
      ]);
    });
  });
