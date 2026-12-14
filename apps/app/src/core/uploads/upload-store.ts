import { t } from "@lingui/core/macro";
import { UPLOAD_HEARTBEAT_MS, type UploadIntakeStatus } from "@meridian/contracts/protocol";

import { UploadRefusedError } from "@/client/api/direct-upload";
import { httpErrorStatus } from "@/client/api/http-client";

export type UploadState =
  | { kind: "uploading"; percent: number | null }
  | { kind: "failed"; message: string; retryable: boolean };

export type UploadRun = (
  signal: AbortSignal,
  onProgress: (percent: number | null) => void,
) => Promise<void>;

export type UploadFrame = { width: number; height: number };

export type UploadStatusCheck = (input: {
  id: string;
  signal: AbortSignal;
}) => Promise<UploadIntakeStatus>;

export type RemoteUploadOutcome =
  | { kind: "uploading" }
  | { kind: "finalized"; documentId: string }
  | { kind: "abandoned" };

const GRACE_MS = 10_000;
const KEPT_MS = 10 * 60_000;
const MISSING_GRACE_MS = 2_000;
const STATUS_ERROR_RETRY_MS = 5_000;

type Waiting = "grace" | "kept";

type Entry = {
  holder: string;
  run: UploadRun | null;
  state: UploadState;
  controller: AbortController;
  held: boolean;
  waiting: Waiting | null;
  since: number;
  timer: ReturnType<typeof setTimeout> | null;
};

type UploadsPresent = () => ReadonlySet<string>;

type Watcher = { holder: string; read: UploadsPresent; last: ReadonlySet<string> };

export type UploadWatch = {
  changed(): void;
  release(): void;
};

type Listener = (changed: ReadonlySet<string>) => void;

type RemoteCheck = {
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
};

const entries = new Map<string, Entry>();
const watchers = new Set<Watcher>();
const NOTHING: ReadonlySet<string> = new Set();
const peers = new Map<object, ReadonlyMap<string, UploadFrame | null>>();
const statusCheckers = new Map<string, Set<UploadStatusCheck>>();
const remoteChecks = new Map<string, RemoteCheck>();
const remoteStatus = new Map<string, Exclude<RemoteUploadOutcome, { kind: "uploading" }>>();
const listeners = new Set<Listener>();

function stopRemoteCheck(id: string): void {
  const active = remoteChecks.get(id);
  if (!active) return;
  remoteChecks.delete(id);
  if (active.timer !== null) clearTimeout(active.timer);
  active.controller.abort();
}

function runRemoteCheck(id: string, check: UploadStatusCheck, attempt: number): void {
  const controller = new AbortController();
  const entry: RemoteCheck = { controller, timer: null };
  remoteChecks.set(id, entry);

  void check({ id, signal: controller.signal })
    .then((answer) => {
      if (remoteChecks.get(id) !== entry) return;
      if (answer.state === "uploading") {
        entry.timer = setTimeout(() => {
          if (remoteChecks.get(id) === entry) runRemoteCheck(id, check, 0);
        }, UPLOAD_HEARTBEAT_MS);
        return;
      }
      if (answer.state === "finalized") {
        remoteChecks.delete(id);
        remoteStatus.set(id, { kind: "finalized", documentId: answer.documentId });
        publish(id);
        return;
      }
      if (answer.state === "expired" || attempt >= 1) {
        remoteChecks.delete(id);
        remoteStatus.set(id, { kind: "abandoned" });
        publish(id);
        return;
      }
      // A freshly inserted slot can arrive before the sender's start request creates the
      // intake row. Re-check once after a brief grace window before declaring it gone.
      entry.timer = setTimeout(() => {
        if (remoteChecks.get(id) === entry) runRemoteCheck(id, check, attempt + 1);
      }, MISSING_GRACE_MS);
    })
    .catch((error: unknown) => {
      if (remoteChecks.get(id) !== entry || controller.signal.aborted) return;
      const status = httpErrorStatus(error);
      if (status === 401 || status === 403 || status === 404) return;
      entry.timer = setTimeout(() => {
        if (remoteChecks.get(id) === entry) runRemoteCheck(id, check, 0);
      }, STATUS_ERROR_RETRY_MS);
    });
}

const REMOTE_UPLOADING: UploadState = { kind: "uploading", percent: null };
let abandonedState: UploadState | null = null;

/** One object per locale, so `uploads.of` can be a `useSyncExternalStore` snapshot. */
function abandoned(): UploadState {
  const message = t`The upload didn't finish.`;
  if (abandonedState?.kind !== "failed" || abandonedState.message !== message) {
    abandonedState = { kind: "failed", message, retryable: false };
  }
  return abandonedState;
}

function statusCheckFor(holder: string): UploadStatusCheck | undefined {
  const checks = statusCheckers.get(holder);
  return checks ? checks.values().next().value : undefined;
}

function syncRemoteChecks(): void {
  const held = new Set<string>();
  const needed = new Map<string, UploadStatusCheck>();
  for (const watcher of watchers) {
    const check = statusCheckFor(watcher.holder);
    for (const id of watcher.last) {
      held.add(id);
      if (check && !needed.has(id)) needed.set(id, check);
    }
  }

  const changed: string[] = [];

  // A decided outcome is final, so it outlives the check that found it while any text holds the id:
  // a remounted composer shows a finished file as ready instead of polling it again.
  for (const id of [...remoteStatus.keys()]) {
    if (!held.has(id) || entries.has(id) || uploads.peerSending(id) !== undefined) {
      remoteStatus.delete(id);
      changed.push(id);
    }
  }

  for (const id of [...remoteChecks.keys()]) {
    if (
      !needed.has(id) ||
      entries.has(id) ||
      uploads.peerSending(id) !== undefined ||
      remoteStatus.has(id)
    ) {
      stopRemoteCheck(id);
      changed.push(id);
    }
  }

  for (const [id, check] of needed) {
    if (
      entries.has(id) ||
      uploads.peerSending(id) !== undefined ||
      remoteStatus.has(id) ||
      remoteChecks.has(id)
    ) {
      continue;
    }
    runRemoteCheck(id, check, 0);
    changed.push(id);
  }

  publish(...changed);
}

function publish(...ids: string[]): void {
  if (ids.length === 0) return;
  const changed = new Set(ids);
  for (const listener of listeners) listener(changed);
}

function mounted(holder: string): boolean {
  for (const watcher of watchers) if (watcher.holder === holder) return true;
  return false;
}

function waitingFor(id: string, entry: Entry): Waiting | "now" | null {
  let shown = false;
  for (const watcher of watchers) if (watcher.last.has(id)) shown = true;
  if (entry.state.kind !== "uploading") return shown ? null : "kept";
  if (shown) return null;
  if (mounted(entry.holder)) return "grace";
  return entry.held ? null : "now";
}

function arm(id: string): void {
  const entry = entries.get(id);
  if (!entry) return;
  const next = waitingFor(id, entry);
  if (next === "now") {
    stop(id);
    return;
  }
  if (next !== entry.waiting) {
    entry.waiting = next;
    entry.since = Date.now();
  }
  if (entry.timer !== null) clearTimeout(entry.timer);
  entry.timer = null;
  if (next === null) return;
  const wait = entry.since + (next === "grace" ? GRACE_MS : KEPT_MS) - Date.now();
  entry.timer = setTimeout(
    () => {
      entry.timer = null;
      if (entries.get(id) !== entry) return;
      if (next === "grace") stop(id);
      else uploads.discard(id);
    },
    Math.max(0, wait),
  );
}

function fail(id: string, entry: Entry, message: string): void {
  setState(id, entry, { kind: "failed", message, retryable: entry.run !== null });
}

function setState(id: string, entry: Entry, state: UploadState): void {
  entry.state = state;
  publish(id);
  arm(id);
}

function stop(id: string): void {
  const entry = entries.get(id);
  if (!entry || entry.state.kind === "failed") return;
  entry.controller.abort();
  fail(id, entry, t`The upload was stopped.`);
}

async function send(id: string, entry: Entry, run: UploadRun): Promise<void> {
  const { controller } = entry;
  const current = () =>
    entries.get(id) === entry && entry.controller === controller && !controller.signal.aborted;
  try {
    await run(controller.signal, (percent) => {
      if (!current() || entry.state.kind !== "uploading" || entry.state.percent === percent) return;
      entry.state = { kind: "uploading", percent };
      publish(id);
    });
    if (!current()) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    entries.delete(id);
    remoteStatus.set(id, { kind: "finalized", documentId: id });
    syncRemoteChecks();
    publish(id);
  } catch (error) {
    if (controller.signal.aborted || !current()) return;
    if (error instanceof UploadRefusedError) entry.run = null;
    fail(
      id,
      entry,
      error instanceof Error && error.message ? error.message : t`The upload failed.`,
    );
  }
}

function settle(watcher: Watcher): void {
  if (entries.size === 0 && remoteStatus.size === 0 && !statusCheckers.has(watcher.holder)) {
    watcher.last = NOTHING;
    return;
  }
  watcher.last = watcher.read();
  const held = new Set<string>();
  for (const other of watchers) {
    if (other.holder !== watcher.holder) continue;
    for (const id of other.last) held.add(id);
  }
  for (const [id, entry] of entries) {
    if (entry.holder === watcher.holder) entry.held = held.has(id);
    arm(id);
  }
  syncRemoteChecks();
}

export const uploads = {
  read: (id: string): UploadState | null => entries.get(id)?.state ?? null,

  peerSending(id: string): UploadFrame | null | undefined {
    for (const announced of peers.values()) if (announced.has(id)) return announced.get(id);
    return undefined;
  },

  remote(id: string): RemoteUploadOutcome | null {
    const decided = remoteStatus.get(id);
    if (decided) return decided;
    return remoteChecks.has(id) ? { kind: "uploading" } : null;
  },

  of(id: string): UploadState | null {
    const local = uploads.read(id);
    if (local) return local;
    if (uploads.peerSending(id) !== undefined || remoteChecks.has(id)) return REMOTE_UPLOADING;
    return remoteStatus.get(id)?.kind === "abandoned" ? abandoned() : null;
  },

  anyPeerSending: (): boolean => peers.size > 0,

  registerStatusCheck(holder: string, check: UploadStatusCheck): () => void {
    let checks = statusCheckers.get(holder);
    if (!checks) {
      checks = new Set();
      statusCheckers.set(holder, checks);
    }
    checks.add(check);
    for (const watcher of watchers) if (watcher.holder === holder) settle(watcher);
    return () => {
      const active = statusCheckers.get(holder);
      if (!active || !active.delete(check)) return;
      if (active.size === 0) statusCheckers.delete(holder);
      syncRemoteChecks();
    };
  },

  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  begin(id: string, holder: string, run: UploadRun): void {
    uploads.discard(id);
    const entry: Entry = {
      holder,
      run,
      state: { kind: "uploading", percent: null },
      controller: new AbortController(),
      held: true,
      waiting: null,
      since: 0,
      timer: null,
    };
    entries.set(id, entry);
    syncRemoteChecks();
    publish(id);
    arm(id);
    void send(id, entry, run);
  },

  refuse(id: string, holder: string, message: string): void {
    uploads.discard(id);
    entries.set(id, {
      holder,
      run: null,
      state: { kind: "failed", message, retryable: false },
      controller: new AbortController(),
      held: true,
      waiting: null,
      since: 0,
      timer: null,
    });
    publish(id);
    arm(id);
  },

  retry(id: string): void {
    const entry = entries.get(id);
    if (!entry?.run || entry.state.kind !== "failed") return;
    entry.controller = new AbortController();
    setState(id, entry, { kind: "uploading", percent: null });
    void send(id, entry, entry.run);
  },

  discard(id: string): void {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.controller.abort();
    syncRemoteChecks();
    publish(id);
  },

  discardHeld(holder: string, ids?: ReadonlySet<string>): void {
    for (const [id, entry] of entries) {
      if (entry.holder === holder && (!ids || ids.has(id))) uploads.discard(id);
    }
  },

  sending(holder: string): string[] {
    return [...entries].flatMap(([id, entry]) =>
      entry.holder === holder && entry.state.kind === "uploading" ? [id] : [],
    );
  },

  watch(holder: string, present: UploadsPresent): UploadWatch {
    const watcher: Watcher = { holder, read: present, last: NOTHING };
    watchers.add(watcher);
    settle(watcher);
    return {
      changed: () => {
        if (watchers.has(watcher)) settle(watcher);
      },
      release() {
        if (!watchers.delete(watcher)) return;
        for (const id of entries.keys()) arm(id);
        syncRemoteChecks();
      },
    };
  },

  reportPeers(room: object, announced: ReadonlyMap<string, UploadFrame | null> | null): void {
    const before = peers.get(room);
    if (announced && announced.size > 0) peers.set(room, announced);
    else peers.delete(room);
    syncRemoteChecks();
    publish(...new Set([...(before?.keys() ?? []), ...(announced?.keys() ?? [])]));
  },
};
