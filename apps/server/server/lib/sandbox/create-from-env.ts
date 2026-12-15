import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UserId } from "@meridian/contracts";
import type { SandboxSpec } from "@meridian-flow/runtime/sandbox";
import {
  createUnisolatedLocalBackend,
  localSandboxPath,
} from "@meridian-flow/runtime/sandbox/local";
import { type EventSink, emitEvent } from "../../domains/observability/index.js";
import {
  createSandboxHost,
  createSandboxUsageMeter,
  type SandboxCreditDebit,
  type SandboxHost,
  type SandboxUsageMeter,
} from "../../domains/runtime/index.js";

const DEFAULT_SANDBOX_IMAGE = "meridian-writer-distro:local";
const DEFAULT_LIFETIME_SECONDS = 3600;

export interface SandboxEnvInput {
  NODE_ENV?: string;
  APP_ENV?: string;
  FLOW_SANDBOX_BACKEND?: string;
  FLOW_SANDBOX_LOCAL_ROOT?: string;
  FLOW_SANDBOX_IMAGE?: string;
  FLOW_SANDBOX_MILLICREDITS_PER_SECOND?: string;
}

export interface CreateSandboxFromEnvDeps {
  eventSink: EventSink;
  debit: SandboxCreditDebit;
}

export interface ConfiguredSandbox {
  readonly sandboxHost: SandboxHost;
  readonly meter: SandboxUsageMeter;
  close(): Promise<void>;
}

function parseRate(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function defaultSpecForWriter(image: string) {
  return (writerId: UserId): SandboxSpec => ({
    name: "flow-sandbox",
    labels: {
      app: "meridian-flow",
      writerId,
    },
    image,
    cpu: 2,
    memoryMiB: 2048,
    network: { kind: "hosts", hosts: ["api.anthropic.com"] },
    mounts: [],
    workdir: "/workspaces",
    lifetimeSeconds: DEFAULT_LIFETIME_SECONDS,
  });
}

export function createSandboxFromEnv(
  environment: SandboxEnvInput,
  deps: CreateSandboxFromEnvDeps,
): ConfiguredSandbox | undefined {
  const backendKind = environment.FLOW_SANDBOX_BACKEND?.trim();
  if (!backendKind) return undefined;

  const isProductionEnv =
    environment.NODE_ENV === "production" || environment.APP_ENV === "production";

  if (backendKind !== "local") {
    emitEvent(deps.eventSink, {
      level: "warn",
      source: "compose",
      name: "sandbox.unsupported_backend",
      payload: {
        backend: backendKind,
        message: `FLOW_SANDBOX_BACKEND=${backendKind} is not yet wired; sandbox is disabled`,
      },
    });
    return undefined;
  }

  if (isProductionEnv) {
    emitEvent(deps.eventSink, {
      level: "warn",
      source: "compose",
      name: "sandbox.local_backend_ignored_in_production",
      payload: {
        message: "Ignoring FLOW_SANDBOX_BACKEND=local in production; sandbox is disabled",
      },
    });
    return undefined;
  }

  const ownedLocalSandboxRoot = !environment.FLOW_SANDBOX_LOCAL_ROOT
    ? join(tmpdir(), `flow-sandboxes-${process.pid}`)
    : null;
  const localSandboxRoot = environment.FLOW_SANDBOX_LOCAL_ROOT || ownedLocalSandboxRoot || tmpdir();
  mkdirSync(localSandboxRoot, { recursive: true });
  const cleanupOwnedSandboxRoot = () => {
    if (!ownedLocalSandboxRoot) return;
    rmSync(ownedLocalSandboxRoot, { recursive: true, force: true });
  };
  if (ownedLocalSandboxRoot) {
    process.once("exit", cleanupOwnedSandboxRoot);
  }

  const image = environment.FLOW_SANDBOX_IMAGE?.trim() || DEFAULT_SANDBOX_IMAGE;
  const meter = createSandboxUsageMeter({
    debit: deps.debit,
    millicreditsPerSecond: parseRate(environment.FLOW_SANDBOX_MILLICREDITS_PER_SECOND, 0),
    onError: (error, writerId) => {
      emitEvent(deps.eventSink, {
        level: "error",
        source: "runtime.sandbox",
        name: "sandbox.usage_debit_failed",
        payload: {
          writerId,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    },
  });

  const sandboxHost = createSandboxHost({
    backend: createUnisolatedLocalBackend({ rootDir: localSandboxRoot }),
    specForWriter: defaultSpecForWriter(image),
    onActiveChange: (writerId, active) => meter.onActiveChange(writerId, active),
    resolveExecPath: (sandbox, sandboxPath) =>
      localSandboxPath(localSandboxRoot, sandbox.id, sandboxPath),
  });

  return {
    sandboxHost,
    meter,
    async close() {
      try {
        await sandboxHost.close();
      } finally {
        try {
          await meter.close();
        } finally {
          if (ownedLocalSandboxRoot) {
            process.off("exit", cleanupOwnedSandboxRoot);
            cleanupOwnedSandboxRoot();
          }
        }
      }
    },
  };
}
