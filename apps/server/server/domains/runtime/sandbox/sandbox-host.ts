import type { ProjectId, ThreadId, UserId } from "@meridian/contracts";
import type { ThreadWorkBinding } from "@meridian/contracts/threads";
import type { Sandbox, SandboxBackend, SandboxSpec } from "@meridian-flow/runtime/sandbox";

const EMPTY_BYTES = new Uint8Array(0);
const CLI_CONFIG_DIR = "/cli-config";
const DEFAULT_IDLE_MS = 10 * 60_000;
const DEFAULT_LIFETIME_SECONDS = 3600;

export interface SandboxDestination {
  writerId: UserId;
  projectId: ProjectId;
  workBinding?: ThreadWorkBinding;
}

/** Ephemeral cloud backends (CF Containers) plug in R2; local and Fly Sprites use the no-op default. */
export interface SessionCheckpointStore {
  restore(input: {
    writerId: UserId;
    chatId: ThreadId;
    sandbox: Sandbox;
    cliConfigDir: string;
    sessionId: string;
    signal?: AbortSignal;
  }): Promise<boolean>;
  save(input: {
    writerId: UserId;
    chatId: ThreadId;
    sandbox: Sandbox;
    cliConfigDir: string;
    sessionId: string;
    signal?: AbortSignal;
  }): Promise<void>;
}

export const NOOP_SESSION_CHECKPOINT_STORE: SessionCheckpointStore = {
  async restore() {
    return false;
  },
  async save() {},
};

export interface SandboxLease {
  readonly sandbox: Sandbox;
  /** Paths ready for `ClaudeRunInput` (translated for unisolated local backend). */
  readonly paths: {
    cwd: string;
    cliConfigDir: string;
    mountHomeDir: string;
    mcpConfigPath: string;
  };
  /** Sandbox-internal path for `sandbox.writeFile` (always starts with `/`). */
  readonly mcpConfigSandboxPath: string;
  /** True iff `sessionId` is present in this sandbox (warm in memory or restored by checkpoint store). */
  hasSession(sessionId: string): boolean;
  /** Records a completed sessionId and persists via `checkpointStore.save` on release. */
  recordSession(sessionId: string): void;
  /** Evicts this sandbox entry (used after pre-start `sandbox_ended` before one-shot retry). */
  invalidate(): Promise<void>;
  /** Releases the 1-CLI slot, runs checkpoint save if recorded, and arms the idle timer. */
  release(): Promise<void>;
}

export interface SandboxHost {
  acquire(input: {
    destination: SandboxDestination;
    chatId: ThreadId;
    resumeSessionId?: string;
    signal?: AbortSignal;
  }): Promise<SandboxLease>;
  /** True iff a live sandbox for this destination currently holds `sessionId`. */
  hasSession(input: { destination: SandboxDestination; sessionId: string }): Promise<boolean>;
  /** Best-effort reclaim when a Work or Draft is soft-deleted/disposed. */
  reclaimDestination(destinationKey: string): Promise<void>;
  /** Stops idle timers, wakes waiters with shutdown error, destroys all live sandboxes. */
  close(): Promise<void>;
}

export interface CreateSandboxHostOptions {
  backend: SandboxBackend;
  idleMs?: number;
  checkpointStore?: SessionCheckpointStore;
  resolveExecPath?: (sandbox: Sandbox, sandboxPath: string) => string;
  specFor?: (input: {
    key: string;
    destination: SandboxDestination;
    destinationKey: string;
  }) => SandboxSpec;
}

export function sandboxDestinationKey(
  destination: Pick<SandboxDestination, "projectId" | "workBinding">,
): string {
  if (destination.workBinding?.draftId) return `draft:${destination.workBinding.draftId}`;
  if (destination.workBinding?.workId) return `work:${destination.workBinding.workId}:live`;
  return `project:${destination.projectId}:live`;
}

function defaultSpec(input: { destinationKey: string }): SandboxSpec {
  return {
    name: "flow-claude",
    labels: {
      app: "meridian-flow",
      destinationKey: input.destinationKey,
    },
    image: "flow-claude:local",
    cpu: 1,
    memoryMiB: 1024,
    network: { kind: "none" },
    mounts: [],
    workdir: "/workspaces",
    lifetimeSeconds: DEFAULT_LIFETIME_SECONDS,
  };
}

interface SlotWaiter {
  resolve: () => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
}

interface SandboxEntry {
  readonly key: string;
  readonly destinationKey: string;
  sandbox: Sandbox | null;
  creating: Promise<Sandbox> | null;
  active: boolean;
  reclaimOnIdle: boolean;
  readonly waiters: SlotWaiter[];
  readonly knownSessions: Set<string>;
  readonly preparedChats: Set<string>;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

function clearIdleTimer(entry: SandboxEntry): void {
  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
}

async function destroyBestEffort(sandbox: Sandbox | null): Promise<void> {
  if (!sandbox) return;
  try {
    await sandbox.destroy({ wait: true });
  } catch {
    // Best-effort cleanup; the provider may already have ended the sandbox.
  }
}

export function createSandboxHost(options: CreateSandboxHostOptions): SandboxHost {
  const {
    backend,
    idleMs = DEFAULT_IDLE_MS,
    checkpointStore = NOOP_SESSION_CHECKPOINT_STORE,
    resolveExecPath = (_, sandboxPath) => sandboxPath,
    specFor = defaultSpec,
  } = options;

  const entries = new Map<string, SandboxEntry>();
  const pendingDestroys = new Set<Promise<void>>();
  let closed = false;
  let closing: Promise<void> | null = null;

  function trackDestroy(sandbox: Sandbox | null): Promise<void> {
    if (!sandbox) return Promise.resolve();
    const pending = destroyBestEffort(sandbox);
    pendingDestroys.add(pending);
    void pending.finally(() => {
      pendingDestroys.delete(pending);
    });
    return pending;
  }

  function getOrCreateEntry(key: string, destinationKey: string): SandboxEntry {
    const existing = entries.get(key);
    if (existing) return existing;
    const created: SandboxEntry = {
      key,
      destinationKey,
      sandbox: null,
      creating: null,
      active: false,
      reclaimOnIdle: false,
      waiters: [],
      knownSessions: new Set(),
      preparedChats: new Set(),
      idleTimer: null,
    };
    entries.set(key, created);
    return created;
  }

  function acquireSlot(entry: SandboxEntry, signal?: AbortSignal): Promise<void> {
    if (closed) return Promise.reject(new Error("SandboxHost is closed"));
    if (signal?.aborted) {
      return Promise.reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error(String(signal.reason ?? "Aborted")),
      );
    }
    clearIdleTimer(entry);
    if (!entry.active) {
      entry.active = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const index = entry.waiters.indexOf(waiter);
        if (index !== -1) entry.waiters.splice(index, 1);
        cleanup();
        reject(
          signal?.reason instanceof Error
            ? signal.reason
            : new Error(String(signal?.reason ?? "Aborted")),
        );
      };
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
      };
      const waiter: SlotWaiter = {
        resolve: () => {
          cleanup();
          resolve();
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
        cleanup,
      };
      entry.waiters.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  function releaseSlot(entry: SandboxEntry): void {
    const nextWaiter = entry.waiters.shift();
    if (nextWaiter) {
      if (closed) {
        nextWaiter.reject(new Error("SandboxHost is closed"));
        releaseSlot(entry);
        return;
      }
      nextWaiter.resolve();
      return;
    }

    entry.active = false;
    if (closed || entry.reclaimOnIdle) {
      entries.delete(entry.key);
      const sandbox = entry.sandbox;
      entry.sandbox = null;
      void trackDestroy(sandbox);
      return;
    }
    if (!entry.sandbox) {
      entries.delete(entry.key);
      return;
    }

    clearIdleTimer(entry);
    const timer = setTimeout(() => {
      entry.idleTimer = null;
      if (entry.active || entry.waiters.length > 0) return;
      entries.delete(entry.key);
      const sandbox = entry.sandbox;
      entry.sandbox = null;
      void trackDestroy(sandbox);
    }, idleMs);
    (timer as { unref?: () => void }).unref?.();
    entry.idleTimer = timer;
  }

  async function ensureSandbox(
    entry: SandboxEntry,
    destination: SandboxDestination,
    signal?: AbortSignal,
  ): Promise<Sandbox> {
    if (entry.sandbox) {
      const code = await entry.sandbox.exitCode();
      if (code === null) return entry.sandbox;
      const dead = entry.sandbox;
      entry.sandbox = null;
      entry.knownSessions.clear();
      entry.preparedChats.clear();
      await destroyBestEffort(dead);
    }

    if (closed) throw new Error("SandboxHost is closed");
    const spec = specFor({
      key: entry.key,
      destination,
      destinationKey: entry.destinationKey,
    });
    const creating = backend.create(spec, signal);
    entry.creating = creating;
    let created: Sandbox;
    try {
      created = await creating;
    } finally {
      if (entry.creating === creating) entry.creating = null;
    }
    if (closed) {
      await destroyBestEffort(created);
      throw new Error("SandboxHost is closed");
    }

    entry.sandbox = created;
    entry.knownSessions.clear();
    entry.preparedChats.clear();
    await created.writeFile(`${CLI_CONFIG_DIR}/.keep`, EMPTY_BYTES, signal);
    return created;
  }

  return {
    async acquire({ destination, chatId, resumeSessionId, signal }) {
      const destinationKey = sandboxDestinationKey(destination);
      const key = `${destination.writerId}:${destinationKey}`;
      const entry = getOrCreateEntry(key, destinationKey);
      await acquireSlot(entry, signal);

      try {
        const sandbox = await ensureSandbox(entry, destination, signal);
        const cwdSandbox = `/workspaces/${chatId}/space`;
        const mountHomeSandbox = `/workspaces/${chatId}/home`;
        const mcpConfigSandboxPath = `/workspaces/${chatId}/mcp-config.json`;

        if (!entry.preparedChats.has(chatId)) {
          await Promise.all([
            sandbox.writeFile(`${cwdSandbox}/.keep`, EMPTY_BYTES, signal),
            sandbox.writeFile(`${mountHomeSandbox}/.keep`, EMPTY_BYTES, signal),
          ]);
          entry.preparedChats.add(chatId);
        }

        if (resumeSessionId && !entry.knownSessions.has(resumeSessionId)) {
          const restored = await checkpointStore.restore({
            writerId: destination.writerId,
            chatId,
            sandbox,
            cliConfigDir: CLI_CONFIG_DIR,
            sessionId: resumeSessionId,
            signal,
          });
          if (restored) entry.knownSessions.add(resumeSessionId);
        }

        const recordedSessions = new Set<string>();
        let invalidated = false;
        let released = false;

        return {
          sandbox,
          paths: {
            cwd: resolveExecPath(sandbox, cwdSandbox),
            cliConfigDir: resolveExecPath(sandbox, CLI_CONFIG_DIR),
            mountHomeDir: resolveExecPath(sandbox, mountHomeSandbox),
            mcpConfigPath: resolveExecPath(sandbox, mcpConfigSandboxPath),
          },
          mcpConfigSandboxPath,
          hasSession(sessionId: string) {
            return !invalidated && entry.sandbox === sandbox && entry.knownSessions.has(sessionId);
          },
          recordSession(sessionId: string) {
            if (invalidated || entry.sandbox !== sandbox) return;
            entry.knownSessions.add(sessionId);
            recordedSessions.add(sessionId);
          },
          async invalidate() {
            if (invalidated) return;
            invalidated = true;
            if (entry.sandbox === sandbox) {
              entry.sandbox = null;
              entry.knownSessions.clear();
              entry.preparedChats.clear();
            }
            await destroyBestEffort(sandbox);
          },
          async release() {
            if (released) return;
            released = true;
            try {
              if (!closed && !invalidated && entry.sandbox === sandbox) {
                for (const sessionId of recordedSessions) {
                  await checkpointStore.save({
                    writerId: destination.writerId,
                    chatId,
                    sandbox,
                    cliConfigDir: CLI_CONFIG_DIR,
                    sessionId,
                  });
                }
              }
            } finally {
              releaseSlot(entry);
            }
          },
        };
      } catch (error) {
        releaseSlot(entry);
        throw error;
      }
    },

    async hasSession({ destination, sessionId }) {
      if (closed) return false;
      const destinationKey = sandboxDestinationKey(destination);
      const key = `${destination.writerId}:${destinationKey}`;
      const entry = entries.get(key);
      if (!entry?.sandbox || !entry.knownSessions.has(sessionId)) return false;
      return (await entry.sandbox.exitCode()) === null;
    },

    async reclaimDestination(destinationKey: string) {
      const toDestroy: Sandbox[] = [];
      for (const entry of entries.values()) {
        if (entry.destinationKey !== destinationKey) continue;
        if (!entry.active && entry.waiters.length === 0) {
          clearIdleTimer(entry);
          entries.delete(entry.key);
          if (entry.sandbox) {
            toDestroy.push(entry.sandbox);
            entry.sandbox = null;
          }
        } else {
          entry.reclaimOnIdle = true;
        }
      }
      await Promise.all(toDestroy.map((sandbox) => destroyBestEffort(sandbox)));
    },

    async close() {
      if (closing) return closing;
      closed = true;
      closing = (async () => {
        const snapshot = [...entries.values()];
        entries.clear();
        const closeError = new Error("SandboxHost is closed");
        const toDestroy: Promise<void>[] = [];

        for (const entry of snapshot) {
          clearIdleTimer(entry);
          while (entry.waiters.length > 0) {
            entry.waiters.shift()?.reject(closeError);
          }
          if (entry.sandbox) {
            const sandbox = entry.sandbox;
            entry.sandbox = null;
            toDestroy.push(destroyBestEffort(sandbox));
          }
          if (entry.creating) {
            const creating = entry.creating;
            toDestroy.push(
              creating.then(
                (sandbox) => destroyBestEffort(sandbox),
                () => undefined,
              ),
            );
          }
        }
        await Promise.all([...toDestroy, ...pendingDestroys]);
      })();
      return closing;
    },
  };
}
