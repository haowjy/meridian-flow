import { type FailureEnd, type FailureLog, noFailureLog } from "@meridian/contracts/failures";
import {
  apiThreadBranchPath,
  type BranchThreadRequest,
  branchThreadResponseSchema,
  type ThreadSnapshotResponse,
} from "@meridian/contracts/protocol";
import type { HandBackResult } from "@meridian/contracts/threads";
import {
  type CommandFailure,
  logCommandFailure,
  nextOccurrence,
  type Occurrence,
} from "../commands";
import {
  classifyAnswer,
  type FrozenRequest,
  type HttpPort,
  postFrozen,
} from "../hand-back/classify";
import type { UnresolvedStatus } from "../hand-back/operation";

export type BranchSwitchCommand = {
  requestId: string;
  targetTurnId: string;
  occurrence: Occurrence;
};

export type BranchSwitchStore = {
  pending(): readonly BranchSwitchCommand[];
  record(command: BranchSwitchCommand): boolean;
  accept(requestId: string, handedBack: HandBackResult["handedBack"]): boolean;
  drop(requestId: string): boolean;
};

export type BranchSwitchPorts = {
  failureLog?: FailureLog;
  http: HttpPort;
  applySnapshot(snapshot: ThreadSnapshotResponse): void;
  store?: BranchSwitchStore;
  newId?: () => string;
};

export type BranchSwitchOutcome =
  | {
      kind: "confirmed";
      command: BranchSwitchCommand;
      snapshot: ThreadSnapshotResponse;
      handedBack: HandBackResult["handedBack"];
    }
  | { kind: "refused"; command: BranchSwitchCommand; status: number }
  | { kind: "ambiguous"; command: BranchSwitchCommand; request: FrozenRequest }
  | { kind: "unsaved"; command: BranchSwitchCommand }
  | { kind: "unwritten"; command: BranchSwitchCommand };

export type UnresolvedBranchSwitch = {
  requestId: string;
  targetTurnId: string;
  status: UnresolvedStatus;
  occurrence: Occurrence;
};

export type BranchSwitchOperation = {
  switchTo(targetTurnId: string): Promise<BranchSwitchOutcome>;
  resume(): Promise<BranchSwitchOutcome[]>;
  retry(requestId: string): Promise<BranchSwitchOutcome | null>;
  dismiss(requestId: string): void;
  reconcile(): void;
  close(): void;
  open(): void;
  unresolved(): readonly UnresolvedBranchSwitch[];
  pendingTargetTurnId(): string | null;
  subscribe(listener: () => void): () => void;
};

export function memoryBranchSwitchStore(
  onHandedBack?: (handedBack: HandBackResult["handedBack"]) => boolean,
): BranchSwitchStore {
  const held = new Map<string, BranchSwitchCommand>();
  return {
    pending: () => [...held.values()],
    record(command) {
      held.set(command.requestId, command);
      return true;
    },
    accept(requestId, handedBack) {
      const ok = onHandedBack ? onHandedBack(handedBack) : true;
      if (ok) held.delete(requestId);
      return ok;
    },
    drop(requestId) {
      held.delete(requestId);
      return true;
    },
  };
}

type Entry = {
  command: BranchSwitchCommand;
  status: UnresolvedStatus;
  failure: CommandFailure;
};

function wire(threadId: string, command: BranchSwitchCommand): FrozenRequest {
  const body: BranchThreadRequest = {
    requestId: command.requestId,
    targetTurnId: command.targetTurnId,
  };
  return { path: apiThreadBranchPath(threadId), body };
}

export function createBranchSwitchOperation(options: {
  threadId: string;
  ports: BranchSwitchPorts;
}): BranchSwitchOperation {
  const { threadId, ports } = options;
  const store = ports.store ?? memoryBranchSwitchStore();
  const mint = ports.newId ?? (() => globalThis.crypto.randomUUID());
  const log = ports.failureLog ?? noFailureLog;

  const entries = new Map<string, Entry>();
  const running = new Map<string, { targetTurnId: string; done: Promise<BranchSwitchOutcome> }>();
  const listeners = new Set<() => void>();
  let closed = false;

  const changed = () => {
    for (const listener of [...listeners]) listener();
  };

  const retire = (requestId: string, end: FailureEnd) => {
    const entry = entries.get(requestId);
    if (entry) logCommandFailure(log, entry.failure, { threadId }, end);
    entries.delete(requestId);
  };

  const fail = (
    command: BranchSwitchCommand,
    status: UnresolvedStatus,
    httpStatus?: number,
  ): void => {
    const failure: CommandFailure = {
      ...command.occurrence,
      kind: status === "refused" ? "refused" : status === "unsaved" ? "unsaved" : "lost",
      ...(httpStatus === undefined ? {} : { status: httpStatus }),
    };
    logCommandFailure(log, failure, { threadId });
    if (closed) {
      logCommandFailure(log, failure, { threadId }, "moot");
      return;
    }
    entries.set(command.requestId, { command, status, failure });
  };

  function attempt(
    command: BranchSwitchCommand,
    save = true,
    previousStatus?: UnresolvedStatus,
  ): Promise<BranchSwitchOutcome> {
    const { requestId, targetTurnId } = command;
    const joined = running.get(requestId);
    if (joined) return joined.done;
    if (save && !store.record(command)) {
      fail(command, previousStatus ?? entries.get(requestId)?.status ?? "unsaved");
      changed();
      return Promise.resolve({ kind: "unsaved", command });
    }
    const done = post(command).finally(() => {
      running.delete(requestId);
      changed();
    });
    running.set(requestId, { targetTurnId, done });
    changed();
    return done;
  }

  async function post(command: BranchSwitchCommand): Promise<BranchSwitchOutcome> {
    const { requestId } = command;
    const request = wire(threadId, command);
    const verdict = classifyAnswer(
      await postFrozen(ports.http, request),
      branchThreadResponseSchema,
    );

    if (verdict.kind === "refused") {
      store.drop(requestId);
      fail(command, "refused", verdict.status);
      return { kind: "refused", command, status: verdict.status };
    }
    if (verdict.kind === "ambiguous") {
      if (!store.pending().some((pending) => pending.requestId === requestId)) {
        retire(requestId, "resolved");
        return { kind: "ambiguous", command, request };
      }
      fail(command, "ambiguous");
      return { kind: "ambiguous", command, request };
    }

    const { snapshot, handedBack } = verdict.answer;
    ports.applySnapshot(snapshot);
    const written =
      handedBack.length > 0 ? store.accept(requestId, handedBack) : store.drop(requestId);
    if (handedBack.length > 0 && !written) {
      fail(command, "unwritten");
      return { kind: "unwritten", command };
    }
    retire(requestId, "resolved");
    return { kind: "confirmed", command, snapshot, handedBack };
  }

  function replay(entry: Entry): Promise<BranchSwitchOutcome> {
    const { requestId } = entry.command;
    const joined = running.get(requestId);
    if (joined) return joined.done;
    retire(requestId, "retried");
    return attempt(
      {
        ...entry.command,
        occurrence: nextOccurrence(entry.command.occurrence.attempt, mint()),
      },
      true,
      entry.status,
    );
  }

  return {
    switchTo(targetTurnId) {
      const flying = [...running.values()].find((item) => item.targetTurnId === targetTurnId);
      if (flying) return flying.done;
      const owed = [...entries.values()].find(
        (entry) => entry.command.targetTurnId === targetTurnId && entry.status !== "refused",
      );
      if (owed) return replay(owed);
      for (const [id, entry] of entries) {
        if (entry.status === "refused" || entry.status === "unsaved") {
          retire(id, "moved_on");
        }
      }
      const requestId = mint();
      return attempt({
        requestId,
        targetTurnId,
        occurrence: nextOccurrence(0, requestId),
      });
    },

    async resume() {
      const outcomes: BranchSwitchOutcome[] = [];
      for (const command of store.pending()) {
        if (!store.pending().some((held) => held.requestId === command.requestId)) continue;
        outcomes.push(await attempt(command, false));
      }
      return outcomes;
    },

    async retry(requestId) {
      const entry = entries.get(requestId);
      if (!entry || entry.status === "refused") return running.get(requestId)?.done ?? null;
      return replay(entry);
    },

    dismiss(requestId) {
      if (entries.get(requestId)?.status !== "refused") return;
      retire(requestId, "dismissed");
      changed();
    },

    reconcile() {
      const stored = new Set(store.pending().map((command) => command.requestId));
      let moved = false;
      for (const [id, entry] of entries) {
        if (entry.status !== "ambiguous" && entry.status !== "unwritten") continue;
        if (!stored.has(id)) {
          retire(id, "resolved");
          moved = true;
        }
      }
      if (moved) changed();
    },

    open() {
      closed = false;
    },

    close() {
      closed = true;
      for (const id of entries.keys()) retire(id, "moot");
    },

    unresolved() {
      return [...entries.values()].map((entry) => ({
        requestId: entry.command.requestId,
        targetTurnId: entry.command.targetTurnId,
        status: entry.status,
        occurrence: entry.command.occurrence,
      }));
    },

    pendingTargetTurnId() {
      let last: string | null = null;
      for (const item of running.values()) last = item.targetTurnId;
      return last;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
