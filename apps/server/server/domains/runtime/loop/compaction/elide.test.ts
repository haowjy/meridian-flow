import { numberedView } from "@meridian/agent-edit";
import type { Block, JsonObject, Turn } from "@meridian/contracts/threads";
import { expect, it } from "vitest";
import { formatFolderInstructionsSection } from "../../../../shared/space-instructions.js";
import { createCoreToolRegistrations } from "../../tools/core-tools.js";
import { systemUpdate } from "../system-update.js";
import { collectRecordedDocuments, planModelElisions } from "./elide.js";

const registrations = createCoreToolRegistrations(numberedView, {
  read: async () => null,
  write: async () => null,
  work: async () => null,
  ls: async () => null,
  comment: async () => "",
  grep: async () => null,
  bash: async () => null,
});
const policies = (name: string) =>
  registrations.find((registration) => registration.definition.name === name)?.documentText;

function block(id: string, blockType: Block["blockType"], content: Block["content"]): Block {
  return {
    id,
    turnId: "turn",
    responseId: null,
    blockType,
    sequence: 0,
    content,
    status: "complete",
    createdAt: "2026-01-01",
  };
}

function readPair(metadata: JsonObject) {
  return [
    block("call", "tool_use", {
      toolCallId: "call-id",
      toolName: "read",
      input: { path: "manuscript/chapter.md" },
    }),
    block("result", "tool_result", {
      toolCallId: "call-id",
      toolName: "read",
      content: [{ type: "text", text: "OLD DOCUMENT" }],
      metadata,
    }),
  ];
}

function plan(blocks: Block[]) {
  const turns = [{ turn: { id: "turn" } as Turn, blocks }];
  return planModelElisions({
    retainedSuffix: turns,
    recorded: collectRecordedDocuments(turns, policies),
    current: new Map([["00000000-0000-4000-8000-000000000001", "new"]]),
    policies,
  });
}

it("absent evidence fails closed but an explicit empty list carries no text", () => {
  expect(plan(readPair({}))).toHaveLength(1);
  expect(plan(readPair({ documentRevisions: [] }))).toEqual([]);
});

it("strips attached folder instructions from retained-tail tool results and @-references", () => {
  const docId = "00000000-0000-4000-8000-000000000001";
  const unchangedDocId = "00000000-0000-4000-8000-000000000002";
  const wrappedInstructions = systemUpdate(
    formatFolderInstructionsSection([
      { documentId: docId as never, address: "chapters/AGENTS.md", content: "Folder rule" },
    ]),
  );
  const blocks: Block[] = [
    // 1. Stale read with attached instructions -> single stale_read elision drops trailing part
    block("call-stale", "tool_use", {
      toolCallId: "stale-id",
      toolName: "read",
      input: { path: "chapters/ch1" },
    }),
    block("res-stale", "tool_result", {
      toolCallId: "stale-id",
      toolName: "read",
      content: [
        { type: "text", text: "OLD CHAPTER" },
        { type: "text", text: wrappedInstructions },
      ],
      metadata: {
        documentRevisions: [{ documentId: docId, uri: "chapters/ch1", revision: "old" }],
      },
    }),
    // 2. Unchanged move with attached instructions -> "instructions" elision drops final part
    block("call-move", "tool_use", {
      toolCallId: "move-id",
      toolName: "move",
      input: { from: { path: "drafts/ch2" }, path: "chapters/ch2" },
    }),
    block("res-move", "tool_result", {
      toolCallId: "move-id",
      toolName: "move",
      content: [
        { type: "text", text: "Moved drafts/ch2 to chapters/ch2." },
        { type: "text", text: wrappedInstructions },
      ],
      metadata: { treeWrite: true },
    }),
    // 3. Unchanged @-reference with instructionsText -> "instructions" elision strips instructionsText
    block("ref-unchanged", "text", {
      type: "reference",
      kind: "document",
      documentId: unchangedDocId,
      uri: "chapters/ch2",
      text: "@chapters/ch2",
      read: {
        result: "CHAPTER TWO",
        revision: "same",
        instructionsText: wrappedInstructions,
      },
    }),
    // 4. Stale @-reference with instructionsText -> single stale_read elision strips instructionsText
    block("ref-stale", "text", {
      type: "reference",
      kind: "document",
      documentId: docId,
      uri: "chapters/ch1",
      text: "@chapters/ch1",
      read: {
        result: "OLD CHAPTER",
        revision: "old",
        instructionsText: wrappedInstructions,
      },
    }),
  ];

  const turns = [{ turn: { id: "turn" } as Turn, blocks }];
  const elisions = planModelElisions({
    retainedSuffix: turns,
    recorded: collectRecordedDocuments(turns, policies),
    current: new Map([
      [docId, "new"],
      [unchangedDocId, "same"],
    ]),
    policies,
  });

  // At most one elision per blockId
  expect(new Set(elisions.map((e) => e.blockId)).size).toBe(elisions.length);

  const staleRes = elisions.find((e) => e.blockId === "res-stale");
  expect(staleRes?.treatment).toBe("stale_read");
  expect((staleRes?.content as JsonObject | undefined)?.content).toHaveLength(1);

  const moveRes = elisions.find((e) => e.blockId === "res-move");
  expect(moveRes?.treatment).toBe("instructions");
  expect((moveRes?.content as JsonObject | undefined)?.content).toEqual([
    { type: "text", text: "Moved drafts/ch2 to chapters/ch2." },
  ]);
  expect((moveRes?.content as JsonObject | undefined)?.metadata).toEqual({ treeWrite: true });

  const unchangedRef = elisions.find((e) => e.blockId === "ref-unchanged");
  expect(unchangedRef?.treatment).toBe("instructions");
  expect((unchangedRef?.content as JsonObject | undefined)?.read).toEqual({
    result: "CHAPTER TWO",
    revision: "same",
  });

  const staleRef = elisions.find((e) => e.blockId === "ref-stale");
  expect(staleRef?.treatment).toBe("stale_read");
  expect((staleRef?.content as JsonObject | undefined)?.read).not.toHaveProperty(
    "instructionsText",
  );
});
