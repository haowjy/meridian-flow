import { describe, expect, it } from "vitest";
import { workHistorySummary } from "./history-summaries.js";
import { type ModelWork, renderWorkResult } from "./work-result.js";

const SAMPLE_WORK: ModelWork = {
  handle: "w1",
  name: "Act 2 rewrite",
  goal: "Tighten pacing",
  status: "Drafting",
  archivedAt: null,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-02T00:00:00.000Z",
  lastActivityAt: "2026-07-02T00:00:00.000Z",
  pendingDocumentCount: 0,
  pendingFolderCount: 0,
};

describe("renderWorkResult", () => {
  it("renders write_into copy with draft/auto-apply vocabulary", () => {
    expect(
      renderWorkResult(
        {
          outcome: "created",
          targetLabel: "Draft 1",
          applies: "next_reply",
        },
        { command: "write_into" },
      ),
    ).toBe(
      "Created Draft 1 and set this chat's write target to Draft 1. Applies from the next reply.",
    );
    expect(
      renderWorkResult(
        { outcome: "switched", targetLabel: "auto-apply", applies: "next_reply" },
        { command: "write_into" },
      ),
    ).toBe("This chat's write target is now auto-apply. Applies from the next reply.");
    expect(
      renderWorkResult(
        { outcome: "unchanged", targetLabel: "auto-apply" },
        { command: "write_into" },
      ),
    ).toBe("This chat is already writing to auto-apply.");
  });

  it("renders work list for both legacy arrays and new object results", () => {
    const legacy = renderWorkResult([SAMPLE_WORK as never], { command: "list" });
    expect(legacy).toContain("w1  Act 2 rewrite (Drafting)");
    expect(legacy).not.toContain("Current Work:");

    const current = renderWorkResult(
      {
        works: [SAMPLE_WORK as never],
        currentWorkHandle: "w1",
        targetLabel: "Draft 1",
      },
      { command: "list" },
    );
    expect(current).toContain("w1  Act 2 rewrite (Drafting)");
    expect(current).toContain("Current Work: w1 · Write target: Draft 1");

    const autoApply = renderWorkResult(
      {
        works: [],
        currentWorkHandle: null,
        targetLabel: null,
      },
      { command: "list", archived: true },
    );
    expect(autoApply).toContain("No archived Works.");
    expect(autoApply).toContain("Current Work: None · Write target: auto-apply (edits land live)");
  });
});

describe("workHistorySummary", () => {
  it("summarizes both legacy arrays and new work list objects", () => {
    expect(workHistorySummary({ command: "list" }, [])).toBe("0 Works");
    expect(workHistorySummary({ command: "list" }, [SAMPLE_WORK as never])).toBe("1 Work");
    expect(
      workHistorySummary(
        { command: "list" },
        {
          works: [SAMPLE_WORK as never, { ...SAMPLE_WORK, handle: "w2" } as never],
          currentWorkHandle: "w1",
          writeTarget: "auto-apply",
          nextWriteTarget: "auto-apply",
        },
      ),
    ).toBe("2 Works");
  });
});
