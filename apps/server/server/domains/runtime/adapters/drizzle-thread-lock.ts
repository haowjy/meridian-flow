import { AsyncLocalStorage } from "node:async_hooks";
import type { Database } from "@meridian/database";
import {
  getDrizzleTransactionLocal,
  requireWriteKeys,
  runInDrizzleTransaction,
  setDrizzleTransactionLocal,
} from "../../../shared/drizzle-transaction.js";
import { lockThreadAsRuntime } from "../../../shared/thread-work-lock.js";
import type { ThreadLock } from "../loop/thread-lock.js";
import { noteThreadLocked, type RunStatePublisher } from "./drizzle-run-state.js";

export function createDrizzleThreadLock(
  db: Database,
  events: RunStatePublisher["events"] | null = null,
): ThreadLock {
  return {
    async withThreadLock(threadId, operation, options) {
      const projectId = options?.projectId;
      const writeKeys = projectId ? { projects: [projectId] } : undefined;
      return runInDrizzleTransaction(
        db,
        { label: options?.label ?? "thread.lock", writeKeys },
        async () => {
          const { alreadyHeld, later } = noteThreadLock(threadId);
          if (!alreadyHeld) {
            const thread = await lockThreadAsRuntime(db, threadId, { skipLockedAsks: later });
            if (projectId && thread) requireWriteKeys({ projects: [thread.projectId] });
          }
          noteThreadLocked(threadId, events && { db, events });
          return operation();
        },
      );
    },
  };
}

const lockedThreads = {};
const multiThreadLocker = new AsyncLocalStorage<true>();

export function asMultiThreadLocker<T>(operation: () => Promise<T>): Promise<T> {
  return multiThreadLocker.run(true, operation);
}

const assertLockOrder = process.env.NODE_ENV !== "production";

function noteThreadLock(threadId: string): { alreadyHeld: boolean; later: boolean } {
  let locked = getDrizzleTransactionLocal<Set<string>>(lockedThreads);
  if (!locked) {
    locked = new Set();
    setDrizzleTransactionLocal(lockedThreads, locked);
  }
  const alreadyHeld = locked.has(threadId);
  const later = locked.size > 0;
  if (assertLockOrder && later && !alreadyHeld && multiThreadLocker.getStore() !== true)
    throw new Error(
      `Thread lock ${threadId} taken while holding ${[...locked].join(", ")}: only lineage cancellation may lock several threads`,
    );
  locked.add(threadId);
  return { alreadyHeld, later };
}
