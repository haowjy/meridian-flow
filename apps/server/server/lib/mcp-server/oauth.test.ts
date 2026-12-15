import { describe, expect, it } from "vitest";
import { resolveMcpClientLabel } from "./oauth.js";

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
