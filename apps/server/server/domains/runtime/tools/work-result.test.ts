import { describe, expect, it } from "vitest";
import { resolveMcpClientLabel } from "../../../lib/mcp-server/oauth.js";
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
  it("renders immediate and next-reply write_mode copy with draft/auto-apply vocabulary", () => {
    expect(
      renderWorkResult({ mode: "draft", applies: "immediate" }, { command: "write_mode" }),
    ).toBe("AI write mode is now draft. Your next edit will use it.");
    expect(
      renderWorkResult({ mode: "direct", applies: "immediate" }, { command: "write_mode" }),
    ).toBe("AI write mode is now auto-apply. Your next edit will use it.");
    expect(
      renderWorkResult({ mode: "draft", applies: "next_reply" }, { command: "write_mode" }),
    ).toBe("AI write mode will change to draft from the next reply.");
    expect(renderWorkResult({ mode: "direct" }, { command: "write_mode" })).toBe(
      "AI write mode will change to auto-apply from the next reply.",
    );
  });

  it("renders work list for both legacy arrays and new object results", () => {
    const legacy = renderWorkResult([SAMPLE_WORK as never], { command: "list" });
    expect(legacy).toContain("w1  Act 2 rewrite (Drafting)");
    expect(legacy).not.toContain("Current Work:");

    const current = renderWorkResult(
      {
        works: [SAMPLE_WORK as never],
        currentWorkHandle: "w1",
        writeMode: "draft",
        effectiveWriteMode: "draft",
      },
      { command: "list" },
    );
    expect(current).toContain("w1  Act 2 rewrite (Drafting)");
    expect(current).toContain("Current Work: w1 · Write mode: draft");
    expect(current).not.toContain("takes effect next reply");

    const pendingSwitch = renderWorkResult(
      {
        works: [],
        currentWorkHandle: null,
        writeMode: "direct",
        effectiveWriteMode: "draft",
      },
      { command: "list", archived: true },
    );
    expect(pendingSwitch).toContain("No archived Works.");
    expect(pendingSwitch).toContain(
      "Current Work: None · Write mode: draft (edits wait in this chat's draft until the writer applies or discards them; .meridian/scratch/, ~/.mars/ and ~/.meridian/ stay live) (takes effect next reply)",
    );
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
          writeMode: "direct",
          effectiveWriteMode: "direct",
        },
      ),
    ).toBe("2 Works");
  });
});

describe("resolveMcpClientLabel", () => {
  it("distinguishes Claude Code vs Claude web and Codex vs ChatGPT web", () => {
    expect(resolveMcpClientLabel("https://claude.ai/oauth/claude-code")).toBe("Claude Code");
    expect(resolveMcpClientLabel("https://claude.ai/oauth/web")).toBe("Claude");
    expect(resolveMcpClientLabel("https://chatgpt.com/oauth/codex")).toBe("Codex");
    expect(resolveMcpClientLabel("https://chatgpt.com/oauth/web")).toBe("ChatGPT");
    expect(resolveMcpClientLabel(undefined, "chatgpt")).toBe("ChatGPT");
    expect(resolveMcpClientLabel(undefined, "codex-cli")).toBe("Codex");
  });
});
