import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UserId } from "@meridian/contracts";
import type { Sandbox, SandboxBackend, SandboxSpec } from "@meridian-flow/runtime/sandbox";
import { createDockerSandboxBackend } from "@meridian-flow/runtime/sandbox/docker";
import { createFlySpritesSandboxBackend } from "@meridian-flow/runtime/sandbox/fly";
import {
  createUnisolatedLocalBackend,
  localSandboxPath,
} from "@meridian-flow/runtime/sandbox/local";
import writerDistro from "../../../../../tools/sandbox/writer-distro/version.json" with {
  type: "json",
};
import { type EventSink, emitEvent } from "../../domains/observability/index.js";
import {
  createSandboxHost,
  createSandboxUsageMeter,
  type SandboxCreditDebit,
  type SandboxHost,
  type SandboxTaskPolicy,
  type SandboxUsageMeter,
} from "../../domains/runtime/index.js";

const DEFAULT_SANDBOX_IMAGE = `${writerDistro.image}:${writerDistro.version}`;
// 4 millicredits/s ≈ $0.144/hr active compute (100,000 millicredits = $1.00).
const DEFAULT_FLY_MILLICREDITS_PER_SECOND = 4;

export interface SandboxEnvInput {
  NODE_ENV?: string;
  APP_ENV?: string;
  SANDBOX_BACKEND?: string;
  SANDBOX_LOCAL_ROOT?: string;
  SANDBOX_IMAGE?: string;
  SANDBOX_MILLICREDITS_PER_SECOND?: string;
  FLY_SPRITES_TOKEN?: string;
  FLY_SPRITES_BASE_URL?: string;
  FLY_SPRITES_PREFIX?: string;
}

export interface CreateSandboxFromEnvDeps {
  eventSink: EventSink;
  debit: SandboxCreditDebit;
  taskPolicy?: Partial<SandboxTaskPolicy>;
}

export interface ConfiguredSandbox {
  readonly sandboxHost: SandboxHost;
  readonly meter: SandboxUsageMeter;
  readonly taskPolicy?: Partial<SandboxTaskPolicy>;
  close(): Promise<void>;
}

interface SelectedBackend {
  backend: SandboxBackend;
  millicreditsPerSecond: number;
  nameForWriter: (writerId: UserId) => string;
  resolveExecPath?: (sandbox: Sandbox, sandboxPath: string) => string;
  onClose?: () => void;
}

function parseRate(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function envTag(environment: SandboxEnvInput): string {
  const raw = (environment.APP_ENV || environment.NODE_ENV || "dev").trim().toLowerCase();
  const sanitized = raw.replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return sanitized || "dev";
}

function defaultSpecForWriter(
  image: string,
  env: string,
  nameForWriter: (writerId: UserId) => string,
) {
  return (writerId: UserId): SandboxSpec => ({
    name: nameForWriter(writerId),
    labels: {
      app: "meridian-flow",
      env,
      writerId,
    },
    image,
    cpu: 2,
    memoryMiB: 2048,
    network: { kind: "internet" },
    mounts: [],
    workdir: "/workspaces",
  });
}

function selectBackend(
  backendKind: string,
  env: string,
  environment: SandboxEnvInput,
  deps: CreateSandboxFromEnvDeps,
): SelectedBackend | undefined {
  const isProductionEnv =
    environment.NODE_ENV === "production" || environment.APP_ENV === "production";

  if (backendKind === "local") {
    if (isProductionEnv) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "compose",
        name: "sandbox.local_backend_ignored_in_production",
        payload: {
          message: "Ignoring SANDBOX_BACKEND=local in production; sandbox is disabled",
        },
      });
      return undefined;
    }

    const ownedLocalSandboxRoot = !environment.SANDBOX_LOCAL_ROOT
      ? join(tmpdir(), `flow-sandboxes-${process.pid}`)
      : null;
    const localSandboxRoot = environment.SANDBOX_LOCAL_ROOT || ownedLocalSandboxRoot || tmpdir();
    mkdirSync(localSandboxRoot, { recursive: true });
    const cleanupOwnedSandboxRoot = () => {
      if (!ownedLocalSandboxRoot) return;
      rmSync(ownedLocalSandboxRoot, { recursive: true, force: true });
    };
    if (ownedLocalSandboxRoot) {
      process.once("exit", cleanupOwnedSandboxRoot);
    }

    return {
      backend: createUnisolatedLocalBackend({ rootDir: localSandboxRoot }),
      millicreditsPerSecond: parseRate(environment.SANDBOX_MILLICREDITS_PER_SECOND, 0),
      nameForWriter: (writerId) => `flow-sandbox-${writerId}`,
      resolveExecPath: (sandbox, sandboxPath) =>
        localSandboxPath(localSandboxRoot, sandbox.id, sandboxPath),
      onClose: ownedLocalSandboxRoot
        ? () => {
            process.off("exit", cleanupOwnedSandboxRoot);
            cleanupOwnedSandboxRoot();
          }
        : undefined,
    };
  }

  if (backendKind === "docker") {
    if (isProductionEnv) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "compose",
        name: "sandbox.docker_backend_ignored_in_production",
        payload: {
          message: "Ignoring SANDBOX_BACKEND=docker in production; sandbox is disabled",
        },
      });
      return undefined;
    }

    return {
      backend: createDockerSandboxBackend(),
      millicreditsPerSecond: parseRate(environment.SANDBOX_MILLICREDITS_PER_SECOND, 0),
      nameForWriter: (writerId) => `flow-sandbox-${writerId}`,
    };
  }

  if (backendKind === "fly") {
    const token = environment.FLY_SPRITES_TOKEN?.trim();
    if (!token) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "compose",
        name: "sandbox.fly_token_missing",
        payload: {
          message: "SANDBOX_BACKEND=fly requires FLY_SPRITES_TOKEN; sandbox is disabled",
        },
      });
      return undefined;
    }

    const baseUrl = environment.FLY_SPRITES_BASE_URL?.trim() || undefined;
    const rawPrefix = environment.FLY_SPRITES_PREFIX?.trim() || `flow-writer-${env}-`;
    const namePrefix = rawPrefix.endsWith("-") ? rawPrefix : `${rawPrefix}-`;

    return {
      backend: createFlySpritesSandboxBackend({
        token,
        ...(baseUrl ? { baseUrl } : {}),
        namePrefix,
      }),
      millicreditsPerSecond: parseRate(
        environment.SANDBOX_MILLICREDITS_PER_SECOND,
        DEFAULT_FLY_MILLICREDITS_PER_SECOND,
      ),
      nameForWriter: (writerId) => writerId,
    };
  }

  emitEvent(deps.eventSink, {
    level: "warn",
    source: "compose",
    name: "sandbox.unsupported_backend",
    payload: {
      backend: backendKind,
      message: `SANDBOX_BACKEND=${backendKind} is not supported; sandbox is disabled`,
    },
  });
  return undefined;
}

export function createSandboxFromEnv(
  environment: SandboxEnvInput,
  deps: CreateSandboxFromEnvDeps,
): ConfiguredSandbox | undefined {
  const backendKind = environment.SANDBOX_BACKEND?.trim();
  if (!backendKind) return undefined;

  const env = envTag(environment);
  const selected = selectBackend(backendKind, env, environment, deps);
  if (!selected) return undefined;

  const image = environment.SANDBOX_IMAGE?.trim() || DEFAULT_SANDBOX_IMAGE;
  const meter = createSandboxUsageMeter({
    debit: deps.debit,
    millicreditsPerSecond: selected.millicreditsPerSecond,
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
    backend: selected.backend,
    specForWriter: defaultSpecForWriter(image, env, selected.nameForWriter),
    onActiveChange: (writerId, active) => meter.onActiveChange(writerId, active),
    reapOnStartupLabels: { app: "meridian-flow", env },
    onReapComplete: ({ deleted, failed, error }) => {
      emitEvent(deps.eventSink, {
        level: error || failed > 0 ? "warn" : "info",
        source: "runtime.sandbox",
        name: "sandbox.startup_reap_completed",
        payload: {
          sandboxEnv: env,
          deleted,
          failed,
          ...(error ? { message: error instanceof Error ? error.message : String(error) } : {}),
        },
      });
    },
    ...(selected.resolveExecPath ? { resolveExecPath: selected.resolveExecPath } : {}),
  });

  return {
    sandboxHost,
    meter,
    ...(deps.taskPolicy ? { taskPolicy: deps.taskPolicy } : {}),
    async close() {
      try {
        await sandboxHost.close();
      } finally {
        try {
          await meter.close();
        } finally {
          selected.onClose?.();
        }
      }
    },
  };
}
