import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectId, UserId } from "@meridian/contracts";
import {
  createUnisolatedLocalBackend,
  localSandboxPath,
} from "@meridian-flow/runtime/sandbox/local";
import { type EventSink, emitEvent } from "../../domains/observability/index.js";
import {
  type ClaudeHarnessDeps,
  type CommandResolver,
  createSandboxHost,
  type ModelMaker,
  type ResolveClaudeModelEndpoint,
  resolveTurnRunner,
  type SandboxHost,
  type TurnRunnerSelector,
} from "../../domains/runtime/index.js";

export interface HostedClaudeEnvInput {
  NODE_ENV?: string;
  APP_ENV?: string;
  PORT?: string;
  FLOW_SANDBOX_BACKEND?: string;
  FLOW_SANDBOX_LOCAL_ROOT?: string;
  FLOW_CLAUDE_HARNESS_FORCE?: string;
  FLOW_MCP_INTERNAL_URL?: string;
  FLOW_DEEPSEEK_API_KEY?: string;
  FLOW_CLAUDE_BINARY?: string;
}

export interface CreateHostedClaudeFromEnvDeps {
  eventSink: EventSink;
  modelMaker: ModelMaker;
  mintMcpToken: ClaudeHarnessDeps["mintMcpToken"];
  commands: CommandResolver;
}

export interface HostedClaudeFromEnv {
  claudeHarness: ClaudeHarnessDeps | undefined;
  runnerSelection: TurnRunnerSelector;
  resolveModelEndpoint: ResolveClaudeModelEndpoint | undefined;
  hasRunnerSession: ((writerId: UserId, sessionId: string) => Promise<boolean>) | undefined;
  close(): Promise<void>;
}

export function createHostedClaudeFromEnv(
  environment: HostedClaudeEnvInput,
  deps: CreateHostedClaudeFromEnvDeps,
): HostedClaudeFromEnv {
  const isProductionEnv =
    environment.NODE_ENV === "production" || environment.APP_ENV === "production";
  const useLocalSandbox = !isProductionEnv && environment.FLOW_SANDBOX_BACKEND === "local";

  if (isProductionEnv && environment.FLOW_SANDBOX_BACKEND === "local") {
    emitEvent(deps.eventSink, {
      level: "warn",
      source: "compose",
      name: "sandbox.local_backend_ignored_in_production",
      payload: {
        message:
          "Ignoring FLOW_SANDBOX_BACKEND=local in production; hosted Claude runner is disabled",
      },
    });
  }

  const ownedLocalSandboxRoot =
    useLocalSandbox && !environment.FLOW_SANDBOX_LOCAL_ROOT
      ? join(tmpdir(), `flow-sandboxes-${process.pid}`)
      : null;
  const localSandboxRoot = environment.FLOW_SANDBOX_LOCAL_ROOT || ownedLocalSandboxRoot || tmpdir();
  if (useLocalSandbox) {
    mkdirSync(localSandboxRoot, { recursive: true });
  }
  const cleanupOwnedSandboxRoot = () => {
    if (!ownedLocalSandboxRoot) return;
    rmSync(ownedLocalSandboxRoot, { recursive: true, force: true });
  };
  if (ownedLocalSandboxRoot) {
    process.once("exit", cleanupOwnedSandboxRoot);
  }

  const sandboxHost: SandboxHost | undefined = useLocalSandbox
    ? createSandboxHost({
        backend: createUnisolatedLocalBackend({ rootDir: localSandboxRoot }),
        resolveExecPath: (sandbox, sandboxPath) =>
          localSandboxPath(localSandboxRoot, sandbox.id, sandboxPath),
      })
    : undefined;

  const devForceClaudeHarness =
    sandboxHost !== undefined && !isProductionEnv && environment.FLOW_CLAUDE_HARNESS_FORCE === "1";

  const mcpInternalBaseUrl = (
    environment.FLOW_MCP_INTERNAL_URL || `http://127.0.0.1:${environment.PORT || "3000"}`
  ).replace(/\/+$/, "");

  const resolveModelEndpoint: ResolveClaudeModelEndpoint | undefined = useLocalSandbox
    ? () => {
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
      }
    : undefined;

  const runnerSelection: TurnRunnerSelector = {
    modelMaker: deps.modelMaker,
    resolveRunner: (input) =>
      resolveTurnRunner({
        ...input,
        devForceClaudeHarness,
      }),
  };

  const claudeHarness: ClaudeHarnessDeps | undefined =
    sandboxHost && resolveModelEndpoint
      ? {
          sandboxHost,
          resolveModelEndpoint,
          mintMcpToken: deps.mintMcpToken,
          mcpUrlFor: (projectId: ProjectId) =>
            `${mcpInternalBaseUrl}/api/projects/${projectId}/mcp`,
          commands: deps.commands,
          ...(environment.FLOW_CLAUDE_BINARY ? { binary: environment.FLOW_CLAUDE_BINARY } : {}),
        }
      : undefined;

  return {
    claudeHarness,
    runnerSelection,
    resolveModelEndpoint,
    hasRunnerSession: sandboxHost
      ? (writerId: UserId, sessionId: string) => sandboxHost.hasSession(writerId, sessionId)
      : undefined,
    async close() {
      try {
        await sandboxHost?.close();
      } finally {
        if (ownedLocalSandboxRoot) {
          process.off("exit", cleanupOwnedSandboxRoot);
          cleanupOwnedSandboxRoot();
        }
      }
    },
  };
}
