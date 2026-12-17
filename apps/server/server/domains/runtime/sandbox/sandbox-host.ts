import type { ThreadId, UserId } from "@meridian/contracts";
import {
  type Sandbox,
  type SandboxBackend,
  SandboxEndedError,
  type SandboxSpec,
} from "@meridian-flow/runtime/sandbox";

const EMPTY_BYTES = new Uint8Array(0);
const CLI_CONFIG_DIR = "/cli-config";
const DEFAULT_IDLE_MS = 10 * 60_000;

export interface ChatLease {
  readonly sandbox: Sandbox;
  /** Paths ready for `ClaudeRunInput` (translated for unisolated local backend). */
  readonly paths: {
    cwd: string;
    cliConfigDir: string;
    mountHomeDir: string;
    mcpConfigPath: string;
  };
  /** Sandbox-internal path for `sandbox.writeFile` / `sandbox.readFile` (always starts with `/`). */
  readonly workspaceSandboxPath: string;
  /** Sandbox-internal path for `sandbox.writeFile` (always starts with `/`). */
  readonly mcpConfigSandboxPath: string;
  /** Chat IDs currently holding an active lease on this writer's sandbox. */
  activeChatIds(): ReadonlySet<string>;
  /** True iff `sessionId` is present in this sandbox. */
  hasSession(sessionId: string): boolean;
  /** Records a completed sessionId on this sandbox. */
  recordSession(sessionId: string): void;
  /** Evicts this writer's sandbox entry (used after pre-start `sandbox_ended` before one-shot retry). */
  invalidate(): Promise<void>;
  /** Releases this chat lease and arms the writer sandbox idle timer when no chats remain active. */
  release(): Promise<void>;
}

export interface SandboxHost {
  /** Opens a chat lease on the writer's sandbox, creating the sandbox when none is live. */
  openChat(writerId: UserId, chatId: ThreadId, signal?: AbortSignal): Promise<ChatLease>;
  /** True iff a live sandbox for this writer currently holds `sessionId`. */
  hasSession(writerId: UserId, sessionId: string): Promise<boolean>;
  /** Stops idle timers and destroys all live sandboxes. */
  close(): Promise<void>;
}

export interface CreateSandboxHostOptions {
  backend: SandboxBackend;
  idleMs?: number;
  /** Builds the SandboxSpec for a writer. */
  specForWriter: (writerId: UserId) => SandboxSpec;
  /** Invoked once inside single-flight creation before a newly created sandbox is handed to callers. */
  onSandboxReady?: (sandbox: Sandbox, signal?: AbortSignal) => Promise<void>;
  /** Fired when a writer's active lease count transitions 0 -> 1 (true) or 1 -> 0 (false). */
  onActiveChange?: (writerId: UserId, active: boolean) => void;
  /** When set, lists sandboxes matching these labels on startup and destroys any not held by this host. */
  reapOnStartupLabels?: Record<string, string>;
  /** Fired once the startup orphan reaper finishes (or fails). */
  onReapComplete?: (result: { deleted: number; failed: number; error?: unknown }) => void;
  resolveExecPath?: (sandbox: Sandbox, sandboxPath: string) => string;
}

interface WriterEntry {
  readonly writerId: UserId;
  sandbox: Sandbox | null;
  creating: Promise<Sandbox> | null;
  activeLeases: number;
  readonly activeChats: Map<string, number>;
  readonly knownSessions: Set<string>;
  readonly preparedChats: Set<string>;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

function clearIdleTimer(entry: WriterEntry): void {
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
    specForWriter,
    onSandboxReady,
    onActiveChange,
    reapOnStartupLabels,
    onReapComplete,
    resolveExecPath = (_, path) => path,
  } = options;

  const entries = new Map<UserId, WriterEntry>();
  const pendingDestroys = new Set<Promise<void>>();
  const reaperAbort = new AbortController();
  let closed = false;
  let closing: Promise<void> | null = null;

  async function isHeldByHost(id: string): Promise<boolean> {
    for (const entry of entries.values()) {
      if (entry.sandbox?.id === id) return true;
    }
    const inFlight = [...entries.values()]
      .map((entry) => entry.creating)
      .filter((pending): pending is Promise<Sandbox> => pending !== null);
    if (inFlight.length > 0) {
      await Promise.allSettled(inFlight);
      for (const entry of entries.values()) {
        if (entry.sandbox?.id === id) return true;
      }
    }
    return false;
  }

  if (reapOnStartupLabels) {
    const labels = reapOnStartupLabels;
    void (async () => {
      let deleted = 0;
      let failed = 0;
      try {
        const orphans: { id: string; destroy: Sandbox["destroy"] }[] = [];
        for await (const ref of backend.list(labels, reaperAbort.signal)) {
          if (closed) return;
          if (!(await isHeldByHost(ref.id))) {
            orphans.push(ref);
          }
        }
        await Promise.all(
          orphans.map(async (ref) => {
            if (closed || (await isHeldByHost(ref.id))) return;
            try {
              await ref.destroy({ wait: true, signal: reaperAbort.signal });
              deleted += 1;
            } catch {
              failed += 1;
            }
          }),
        );
        if (!closed) onReapComplete?.({ deleted, failed });
      } catch (error) {
        if (!closed) onReapComplete?.({ deleted, failed, error });
      }
    })();
  }

  function notifyActiveChange(writerId: UserId, active: boolean): void {
    if (!onActiveChange) return;
    try {
      onActiveChange(writerId, active);
    } catch {
      // Metering hooks must not break sandbox lease lifecycle.
    }
  }

  function decrementLease(entry: WriterEntry, chatId: string): void {
    const chatCount = (entry.activeChats.get(chatId) ?? 0) - 1;
    if (chatCount <= 0) entry.activeChats.delete(chatId);
    else entry.activeChats.set(chatId, chatCount);

    const wasActive = entry.activeLeases > 0;
    entry.activeLeases = Math.max(0, entry.activeLeases - 1);
    if (wasActive && entry.activeLeases === 0) {
      notifyActiveChange(entry.writerId, false);
    }
  }

  function trackDestroy(sandbox: Sandbox | null): Promise<void> {
    if (!sandbox) return Promise.resolve();
    const pending = destroyBestEffort(sandbox);
    pendingDestroys.add(pending);
    void pending.finally(() => {
      pendingDestroys.delete(pending);
    });
    return pending;
  }

  function getOrCreateEntry(writerId: UserId): WriterEntry {
    const existing = entries.get(writerId);
    if (existing) return existing;
    const created: WriterEntry = {
      writerId,
      sandbox: null,
      creating: null,
      activeLeases: 0,
      activeChats: new Map(),
      knownSessions: new Set(),
      preparedChats: new Set(),
      idleTimer: null,
    };
    entries.set(writerId, created);
    return created;
  }

  function armIdleTimerIfUnused(entry: WriterEntry): void {
    if (entry.activeLeases > 0) return;
    if (closed) {
      entries.delete(entry.writerId);
      const sandbox = entry.sandbox;
      entry.sandbox = null;
      void trackDestroy(sandbox);
      return;
    }
    if (!entry.sandbox) {
      entries.delete(entry.writerId);
      return;
    }
    clearIdleTimer(entry);
    const timer = setTimeout(() => {
      entry.idleTimer = null;
      if (entry.activeLeases > 0) return;
      entries.delete(entry.writerId);
      const sandbox = entry.sandbox;
      entry.sandbox = null;
      void trackDestroy(sandbox);
    }, idleMs);
    (timer as { unref?: () => void }).unref?.();
    entry.idleTimer = timer;
  }

  async function ensureSandbox(entry: WriterEntry, signal?: AbortSignal): Promise<Sandbox> {
    if (closed) throw new Error("SandboxHost is closed");
    clearIdleTimer(entry);

    const current = entry.sandbox;
    if (current) {
      if ((await current.exitCode()) === null) return current;
      if (entry.sandbox === current) {
        entry.sandbox = null;
        entry.knownSessions.clear();
        entry.preparedChats.clear();
      }
      await destroyBestEffort(current);
    }

    if (entry.creating) {
      return entry.creating;
    }

    const creating = (async () => {
      const created = await backend.create(specForWriter(entry.writerId), signal);
      try {
        if (closed) {
          throw new Error("SandboxHost is closed");
        }
        await created.writeFile(`${CLI_CONFIG_DIR}/.keep`, EMPTY_BYTES, signal);
        if (onSandboxReady) {
          await onSandboxReady(created, signal);
        }
        if (closed) {
          throw new Error("SandboxHost is closed");
        }
      } catch (error) {
        await destroyBestEffort(created);
        throw error;
      }
      entry.sandbox = created;
      entry.knownSessions.clear();
      entry.preparedChats.clear();
      return created;
    })();
    entry.creating = creating;
    try {
      return await creating;
    } finally {
      if (entry.creating === creating) entry.creating = null;
    }
  }

  return {
    async openChat(writerId: UserId, chatId: ThreadId, signal?: AbortSignal): Promise<ChatLease> {
      if (closed) throw new Error("SandboxHost is closed");
      signal?.throwIfAborted();
      const entry = getOrCreateEntry(writerId);
      // Count the lease before any await so a concurrent release can't idle out or drop this entry.
      clearIdleTimer(entry);
      const wasActive = entry.activeLeases > 0;
      entry.activeLeases += 1;
      entry.activeChats.set(chatId, (entry.activeChats.get(chatId) ?? 0) + 1);
      if (!wasActive) notifyActiveChange(writerId, true);

      let activeSandbox: Sandbox | null = null;
      try {
        activeSandbox = await ensureSandbox(entry, signal);
        const leasedSandbox = activeSandbox;
        const cwdSandbox = `/workspaces/${chatId}/space`;
        const mountHomeSandbox = `/workspaces/${chatId}/home`;
        const mcpConfigSandboxPath = `/workspaces/${chatId}/mcp-config.json`;

        if (!entry.preparedChats.has(chatId)) {
          await Promise.all([
            leasedSandbox.writeFile(`${cwdSandbox}/.keep`, EMPTY_BYTES, signal),
            leasedSandbox.writeFile(`${mountHomeSandbox}/.keep`, EMPTY_BYTES, signal),
          ]);
          entry.preparedChats.add(chatId);
        }

        let invalidated = false;
        let released = false;

        return {
          sandbox: leasedSandbox,
          paths: {
            cwd: resolveExecPath(leasedSandbox, cwdSandbox),
            cliConfigDir: resolveExecPath(leasedSandbox, CLI_CONFIG_DIR),
            mountHomeDir: resolveExecPath(leasedSandbox, mountHomeSandbox),
            mcpConfigPath: resolveExecPath(leasedSandbox, mcpConfigSandboxPath),
          },
          workspaceSandboxPath: cwdSandbox,
          mcpConfigSandboxPath,
          activeChatIds() {
            return new Set(entry.activeChats.keys());
          },
          hasSession(sessionId: string) {
            return (
              !invalidated && entry.sandbox === leasedSandbox && entry.knownSessions.has(sessionId)
            );
          },
          recordSession(sessionId: string) {
            if (invalidated || entry.sandbox !== leasedSandbox) return;
            entry.knownSessions.add(sessionId);
          },
          async invalidate() {
            if (invalidated) return;
            invalidated = true;
            if (entry.sandbox === leasedSandbox) {
              entry.sandbox = null;
              entry.knownSessions.clear();
              entry.preparedChats.clear();
            }
            await destroyBestEffort(leasedSandbox);
          },
          async release() {
            if (released) return;
            released = true;
            decrementLease(entry, chatId);
            armIdleTimerIfUnused(entry);
          },
        };
      } catch (error) {
        if (
          error instanceof SandboxEndedError &&
          activeSandbox &&
          entry.sandbox === activeSandbox
        ) {
          entry.sandbox = null;
          entry.knownSessions.clear();
          entry.preparedChats.clear();
          void trackDestroy(activeSandbox);
        }
        decrementLease(entry, chatId);
        armIdleTimerIfUnused(entry);
        throw error;
      }
    },

    async hasSession(writerId: UserId, sessionId: string) {
      if (closed) return false;
      const entry = entries.get(writerId);
      if (!entry?.sandbox || !entry.knownSessions.has(sessionId)) return false;
      return (await entry.sandbox.exitCode()) === null;
    },

    async close() {
      if (closing) return closing;
      closed = true;
      reaperAbort.abort();
      closing = (async () => {
        const snapshot = [...entries.values()];
        entries.clear();
        const toDestroy: Promise<void>[] = [];

        for (const entry of snapshot) {
          clearIdleTimer(entry);
          entry.activeChats.clear();
          if (entry.activeLeases > 0) {
            entry.activeLeases = 0;
            notifyActiveChange(entry.writerId, false);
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
