import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { UserId } from "@meridian/contracts";
import type { Sandbox, SandboxBackend, SandboxSpec } from "@meridian-flow/runtime/sandbox";
import { createDockerSandboxBackend } from "@meridian-flow/runtime/sandbox/docker";
import {
  createFlySpritesSandboxBackend,
  type FlyGoldenCheckResult,
} from "@meridian-flow/runtime/sandbox/fly";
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
const DEFAULT_SANDBOX_CPU = writerDistro.cpu;
const DEFAULT_SANDBOX_MEMORY_MIB = writerDistro.memoryMiB;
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
  checkStartupImage?: (image: string, signal?: AbortSignal) => Promise<FlyGoldenCheckResult>;
  onClose?: () => void;
}

function parseRate(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function sanitizeSlug(raw: string, fallback: string, maxLen?: number): string {
  const sanitized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
  const trimmed = maxLen ? sanitized.slice(0, maxLen).replace(/-+$/g, "") : sanitized;
  return trimmed || fallback;
}

function envTag(environment: SandboxEnvInput): string {
  const tag = sanitizeSlug(environment.APP_ENV || environment.NODE_ENV || "dev", "dev");
  return tag === "development" ? "dev" : tag;
}

// The boot reaper deletes every sandbox in its scope, and checkouts on one machine share a Docker
// daemon and a Sprites org, so a dev scope names the checkout too.
function devStackSlug(): string {
  const host = sanitizeSlug(hostname().split(".")[0] ?? "", "local", 12);
  const checkout = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 8);
  return `${host}-${checkout}`;
}

function defaultSpecForWriter(image: string, nameForWriter: (writerId: UserId) => string) {
  return (writerId: UserId): SandboxSpec => ({
    name: nameForWriter(writerId),
    image,
    cpu: DEFAULT_SANDBOX_CPU,
    memoryMiB: DEFAULT_SANDBOX_MEMORY_MIB,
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
      backend: createDockerSandboxBackend({
        scope: { app: "meridian-flow", env, stack: devStackSlug() },
      }),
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

    const explicitPrefix = environment.FLY_SPRITES_PREFIX?.trim();
    if (!explicitPrefix && (env === "staging" || env === "production")) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "compose",
        name: "sandbox.fly_prefix_missing",
        payload: {
          sandboxEnv: env,
          message:
            "SANDBOX_BACKEND=fly requires an explicit FLY_SPRITES_PREFIX in staging and production; sandbox is disabled",
        },
      });
      return undefined;
    }

    const baseUrl = environment.FLY_SPRITES_BASE_URL?.trim() || undefined;
    const rawPrefix = explicitPrefix || `flow-writer-${env}-${devStackSlug()}-`;
    const namePrefix = rawPrefix.endsWith("-") ? rawPrefix : `${rawPrefix}-`;

    const flyBackend = createFlySpritesSandboxBackend({
      token,
      ...(baseUrl ? { baseUrl } : {}),
      namePrefix,
    });

    return {
      backend: flyBackend,
      millicreditsPerSecond: parseRate(
        environment.SANDBOX_MILLICREDITS_PER_SECOND,
        DEFAULT_FLY_MILLICREDITS_PER_SECOND,
      ),
      nameForWriter: (writerId) => writerId,
      checkStartupImage: (image, signal) =>
        flyBackend.checkImage(
          {
            image,
            cpu: DEFAULT_SANDBOX_CPU,
            memoryMiB: DEFAULT_SANDBOX_MEMORY_MIB,
          },
          signal,
        ),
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
    specForWriter: defaultSpecForWriter(image, selected.nameForWriter),
    onActiveChange: (writerId, active) => meter.onActiveChange(writerId, active),
    reapOnStartup: true,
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

  const bootCheckAbort = new AbortController();
  if (selected.checkStartupImage) {
    void selected
      .checkStartupImage(image, bootCheckAbort.signal)
      .then((result) => {
        if (bootCheckAbort.signal.aborted || result.ready) return;
        emitEvent(deps.eventSink, {
          level: "error",
          source: "runtime.sandbox",
          name: "sandbox.golden_image_missing",
          payload: {
            sandboxEnv: env,
            image,
            goldenName: result.goldenName,
            reason: result.reason ?? "golden Sprite is not ready",
          },
        });
      })
      .catch((error) => {
        if (bootCheckAbort.signal.aborted) return;
        emitEvent(deps.eventSink, {
          level: "error",
          source: "runtime.sandbox",
          name: "sandbox.golden_image_check_failed",
          payload: {
            sandboxEnv: env,
            image,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      });
  }

  return {
    sandboxHost,
    meter,
    ...(deps.taskPolicy ? { taskPolicy: deps.taskPolicy } : {}),
    async close() {
      bootCheckAbort.abort();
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
