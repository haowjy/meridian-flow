import type { UserId } from "@meridian/contracts";
import {
  type ClaudeHarnessDeps,
  type CommandResolver,
  executeClaudeHarness,
  type HostedHarness,
  hasClaudeSandboxSession,
  type ResolveClaudeModelEndpoint,
  type SandboxHost,
} from "../../domains/runtime/index.js";

export interface HostedClaudeEnvInput {
  PORT?: string;
  FLOW_CLAUDE_HARNESS_FORCE?: string;
  FLOW_MCP_INTERNAL_URL?: string;
  FLOW_DEEPSEEK_API_KEY?: string;
  FLOW_CLAUDE_BINARY?: string;
}

export interface CreateHostedClaudeFromEnvDeps {
  sandboxHost?: SandboxHost;
  mintMcpToken: ClaudeHarnessDeps["mintMcpToken"];
  commands: CommandResolver;
}

export function createHostedClaudeFromEnv(
  environment: HostedClaudeEnvInput,
  deps: CreateHostedClaudeFromEnvDeps,
): HostedHarness | undefined {
  const { sandboxHost } = deps;
  if (!sandboxHost) return undefined;

  const devForceClaudeHarness = environment.FLOW_CLAUDE_HARNESS_FORCE === "1";
  const mcpInternalBaseUrl = (
    environment.FLOW_MCP_INTERNAL_URL || `http://127.0.0.1:${environment.PORT || "3000"}`
  ).replace(/\/+$/, "");

  const resolveModelEndpoint: ResolveClaudeModelEndpoint = () => {
    const apiKey = environment.FLOW_DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error("FLOW_DEEPSEEK_API_KEY is required for local Claude harness runs");
    }
    return {
      wireModel: "deepseek-chat",
      wire: "anthropic",
      canonicalProvider: "deepseek",
      canonicalModel: "deepseek-chat",
      promptCache: { kind: "automatic", shortTtlSeconds: 3600, longTtlSeconds: 3600 },
      env: {
        ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic",
        ANTHROPIC_API_KEY: apiKey,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      },
    };
  };

  const claudeDeps: ClaudeHarnessDeps = {
    sandboxHost,
    resolveModelEndpoint,
    mintMcpToken: deps.mintMcpToken,
    mcpUrl: `${mcpInternalBaseUrl}/mcp`,
    commands: deps.commands,
    ...(environment.FLOW_CLAUDE_BINARY ? { binary: environment.FLOW_CLAUDE_BINARY } : {}),
  };

  return {
    resolveRunner({ threadKind, turnRole, route }) {
      if (turnRole !== "assistant" || threadKind === "subagent") return "loop";
      // Dev-only force switch; future hosted BYO harness UI/selection will sit behind a generic FLOW_BYO_HARNESS=1 feature flag.
      if (route.kind === "flow_credits" && devForceClaudeHarness) return "claude";
      return "loop";
    },
    execute: (input) => executeClaudeHarness(input, claudeDeps),
    resolveModelEndpoint,
    hasSession: (writerId: UserId, sessionId: string) =>
      hasClaudeSandboxSession(sandboxHost, writerId, sessionId),
    async close() {
      // SandboxHost lifecycle is owned by compose.ts.
    },
  };
}
