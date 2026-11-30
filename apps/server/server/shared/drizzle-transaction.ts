import { AsyncLocalStorage } from "node:async_hooks";
import type { Database } from "@meridian/database";
import { type DetachedWorkTracker, processDetachedWork } from "./detached-work.js";
import { runOutsideEditConfirmation } from "./edit-confirmation.js";
import {
  assertKeysHeld,
  assertNoNestedWrite,
  namesOfWriteKeys,
  runOutsideWriteAttempts,
  type WriteKeyAttempt,
  type WriteKeys,
  WriteKeysMissing,
  type WriteTransaction,
  withWriteKeys,
} from "./write-keys.js";

export type DrizzleDatabase = Database;
export type DrizzleTransaction = Parameters<Parameters<DrizzleDatabase["transaction"]>[0]>[0];
export type DrizzleDb = DrizzleDatabase | DrizzleTransaction;

type DrizzleTransactionContext = {
  db: DrizzleDb;
  afterCommit: Array<() => void | Promise<void>>;
  afterRollback: Array<() => void | Promise<void>>;
  locals: Map<object, unknown>;
  participants: Map<object, ParticipantFrame<unknown>>;
  flushingParticipants: boolean;
  closed: boolean;
  writeAttempt: WriteKeyAttempt;
};

export type DrizzleTransactionParticipant<State> = {
  key: object;
  create(): State;
  fork(parent: State): State;
  merge(parent: State, child: State): State;
  beforeCommit?(state: State): Promise<void>;
};

type ParticipantFrame<State> = {
  participant: DrizzleTransactionParticipant<State>;
  state: State;
};

const transactionStorage = new AsyncLocalStorage<DrizzleTransactionContext>();

function activeTransaction(): DrizzleTransactionContext | undefined {
  const active = transactionStorage.getStore();
  if (active?.closed) {
    throw new Error("Database work ran after its transaction ended");
  }
  return active;
}

function runAsTransactionBody<T>(
  context: DrizzleTransactionContext,
  operation: () => Promise<T>,
): Promise<T> {
  return transactionStorage.run(context, async () => {
    try {
      return await operation();
    } finally {
      context.closed = true;
    }
  });
}

function newTransactionContext(
  db: DrizzleDb,
  writeAttempt: WriteKeyAttempt,
): DrizzleTransactionContext {
  return {
    db,
    writeAttempt,
    afterCommit: [],
    afterRollback: [],
    locals: new Map(),
    participants: new Map(),
    flushingParticipants: false,
    closed: false,
  };
}

export function currentDrizzleDb(db: DrizzleDb): DrizzleDb {
  const active = activeTransaction();
  if (active) return active.db;
  assertOutsideCommandTransaction("A second connection");
  return db;
}

type KeyedTransaction = WriteTransaction & { retryMissingWriteKeys?: boolean };

type TransactionOptions = Partial<KeyedTransaction> & {
  isolationLevel?: "repeatable read";
  accessMode?: "read only";
};

function joinTransaction<T>(
  active: DrizzleTransactionContext,
  operation: () => Promise<T>,
  options: TransactionOptions | undefined,
): Promise<T> {
  if (options?.writeKeys) assertKeysHeld(active.writeAttempt, options.writeKeys);
  return operation();
}

type Operation<T> = () => Promise<T>;

export async function runInDrizzleTransaction<T>(
  db: DrizzleDatabase,
  operation: Operation<T>,
): Promise<T>;
export async function runInDrizzleTransaction<T>(
  db: DrizzleDatabase,
  options: KeyedTransaction,
  operation: Operation<T>,
): Promise<T>;
export async function runInDrizzleTransaction<T>(
  db: DrizzleDatabase,
  ...args: [Operation<T>] | [KeyedTransaction, Operation<T>]
): Promise<T> {
  const [options, operation] = args.length === 1 ? [undefined, args[0]] : args;
  const active = activeTransaction();
  if (active) return joinTransaction(active, operation, options);
  return runNewTransaction(db, operation, options);
}

async function runNewTransaction<T>(
  db: DrizzleDatabase,
  operation: () => Promise<T>,
  options?: TransactionOptions,
  retryCommand = false,
): Promise<T> {
  const label = options?.label ?? "unlabelled";
  let keys = new Set(namesOfWriteKeys(options?.writeKeys));
  let missingKeyRerun = false;
  for (let attempt = 1; ; ) {
    if (keys.size) assertNoNestedWrite(label);
    assertOutsideCommandTransaction("A second connection");
    const writeAttempt = { label, keys, missing: new Set<string>(), open: true };
    const context = newTransactionContext(db, writeAttempt);
    const transact = (beforeBody: (tx: DrizzleTransaction) => Promise<void>) =>
      db.transaction(
        (tx) => {
          context.db = tx;
          return runAsTransactionBody(context, async () => {
            await beforeBody(tx);
            const result = await operation();
            const missing = writeAttempt.missing;
            if (missing.size) throw new WriteKeysMissing([...missing]);
            await flushDrizzleTransactionParticipants(context);
            if (missing.size) throw new WriteKeysMissing([...missing]);
            return result;
          });
        },
        options?.isolationLevel || options?.accessMode
          ? { isolationLevel: options.isolationLevel, accessMode: options.accessMode }
          : undefined,
      );
    let result: T;
    try {
      result = await withWriteKeys(db, writeAttempt, missingKeyRerun, transact, sqlState);
    } catch (cause) {
      const failure = await afterRollbackFailure(context.afterRollback, cause);
      const missing = writeAttempt.missing;
      if (missing.size) {
        if (!(retryCommand || options?.retryMissingWriteKeys) || missingKeyRerun) throw failure;
        missingKeyRerun = true;
        keys = new Set([...keys, ...missing].sort());
        continue;
      }
      if (!retryCommand || attempt++ === COMMAND_ATTEMPTS || !isRetryableTransactionError(failure))
        throw failure;
      continue;
    }
    await dispatchAfterCommit(context.afterCommit);
    return result;
  }
}

const joinsRoots = { name: "joins-roots" };

const commandStorage = new AsyncLocalStorage<DrizzleTransactionContext>();

const COMMAND_CHECKS = process.env.NODE_ENV !== "production";

const COMMAND_ATTEMPTS = 3;

export async function runInCommandTransaction<T>(
  db: DrizzleDatabase,
  operation: Operation<T>,
): Promise<T>;
export async function runInCommandTransaction<T>(
  db: DrizzleDatabase,
  options: WriteTransaction,
  operation: Operation<T>,
): Promise<T>;
export async function runInCommandTransaction<T>(
  db: DrizzleDatabase,
  ...args: [Operation<T>] | [WriteTransaction, Operation<T>]
): Promise<T> {
  if (activeTransaction())
    throw new Error("A command opens its own transaction; it cannot join one");
  const [options, operation] = args.length === 1 ? [undefined, args[0]] : args;
  return runNewTransaction(
    db,
    () => {
      const context = activeTransaction() as DrizzleTransactionContext;
      context.locals.set(joinsRoots, true);
      return commandStorage.run(context, operation);
    },
    options,
    true,
  );
}

export function isInCommandTransaction(): boolean {
  const command = commandStorage.getStore();
  return command !== undefined && !command.closed;
}

export function assertOutsideCommandTransaction(what: string): void {
  if (COMMAND_CHECKS && isInCommandTransaction())
    throw new Error(`${what} inside a command transaction`);
}

export function assertOutsideTransaction(what: string): void {
  if (COMMAND_CHECKS && isInDrizzleTransaction()) throw new Error(`${what} inside a transaction`);
}

export async function runInRootDrizzleTransaction<T>(
  db: DrizzleDatabase,
  operation: () => Promise<T>,
  options?: TransactionOptions,
): Promise<T> {
  const active = activeTransaction();
  if (active?.locals.get(joinsRoots)) return joinTransaction(active, operation, options);
  return transactionStorage.exit(() => runNewTransaction(db, operation, options));
}

export async function runInRootDrizzleReadSnapshot<T>(
  db: DrizzleDatabase,
  operation: () => Promise<T>,
): Promise<T> {
  return runInRootDrizzleTransaction(db, operation, {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
}

export async function runInDrizzleSavepoint<T>(
  db: DrizzleDatabase,
  operation: () => Promise<T>,
): Promise<T> {
  const parent = activeTransaction();
  if (!parent) return runInDrizzleTransaction(db, operation);
  const transactional = parent.db as DrizzleTransaction;
  const child: DrizzleTransactionContext = {
    ...newTransactionContext(transactional, parent.writeAttempt),
    locals: new Map(parent.locals),
    participants: new Map(
      [...parent.participants].map(([key, frame]) => [
        key,
        {
          participant: frame.participant,
          state: frame.participant.fork(frame.state),
        },
      ]),
    ),
  };
  try {
    const result = await transactional.transaction((tx) => {
      child.db = tx;
      return runAsTransactionBody(child, operation);
    });
    parent.afterCommit.push(...child.afterCommit);
    parent.afterRollback.push(...child.afterRollback);
    for (const [key, childFrame] of child.participants) {
      const parentFrame = parent.participants.get(key);
      if (parentFrame) {
        parentFrame.state = parentFrame.participant.merge(parentFrame.state, childFrame.state);
      } else {
        const participant = childFrame.participant;
        parent.participants.set(key, {
          participant,
          state: participant.merge(participant.create(), childFrame.state),
        });
      }
    }
    return result;
  } catch (cause) {
    throw await afterRollbackFailure(child.afterRollback, cause);
  }
}

export function runIsolatedFromAmbientTransaction<T>(
  db: DrizzleDatabase,
  operation: () => Promise<T>,
): Promise<T> {
  return isInDrizzleTransaction() ? runInDrizzleSavepoint(db, operation) : operation();
}

export function enlistDrizzleTransactionParticipant<State>(
  participant: DrizzleTransactionParticipant<State>,
): State {
  const active = activeTransaction();
  if (!active) throw new Error("Drizzle transaction participant requires an ambient transaction");
  const existing = active.participants.get(participant.key) as ParticipantFrame<State> | undefined;
  if (existing) return existing.state;
  if (active.flushingParticipants && participant.beforeCommit) {
    throw new Error("Cannot enlist a before-commit participant while participants are flushing");
  }
  const frame = { participant, state: participant.create() };
  active.participants.set(participant.key, frame as ParticipantFrame<unknown>);
  return frame.state;
}

async function flushDrizzleTransactionParticipants(
  context: DrizzleTransactionContext,
): Promise<void> {
  context.flushingParticipants = true;
  try {
    for (const frame of context.participants.values()) {
      await frame.participant.beforeCommit?.(frame.state);
    }
  } finally {
    context.flushingParticipants = false;
  }
}

export function getDrizzleTransactionLocal<T>(key: object): T | undefined {
  return activeTransaction()?.locals.get(key) as T | undefined;
}

export function setDrizzleTransactionLocal<T>(key: object, value: T): boolean {
  const active = activeTransaction();
  if (!active) return false;
  active.locals.set(key, value);
  return true;
}

// Inside a transaction this resolves at once; the callback runs after commit.
export function runAfterDrizzleCommit(callback: () => void | Promise<void>): Promise<void> {
  const active = activeTransaction();
  if (active) {
    active.afterCommit.push(callback);
    return Promise.resolve();
  }
  return dispatchDetached(callback, processDetachedWork);
}

export function runDetachedAfterDrizzleCommit(
  callback: () => void | Promise<void>,
  tracker: DetachedWorkTracker = processDetachedWork,
): void {
  void runAfterDrizzleCommit(() => {
    void dispatchDetached(callback, tracker);
  });
}

function dispatchDetached(
  callback: () => void | Promise<void>,
  tracker: DetachedWorkTracker,
): Promise<void> {
  const run = tracker.track(Promise.resolve(runOutsideWrite(callback)), "after-commit callback");
  run.catch(warnAfterCommitFailed);
  return run;
}

export function deferUntilDrizzleRollback(callback: () => void | Promise<void>): boolean {
  const active = activeTransaction();
  if (!active) return false;
  active.afterRollback.push(callback);
  return true;
}

export function isRetryableTransactionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  if (code === "40P01" || code === "40001") return true;
  if (error instanceof AggregateError && error.errors.some(isRetryableTransactionError))
    return true;
  return isRetryableTransactionError(error.cause);
}

export function sqlState(cause: unknown): string | null {
  let current: unknown = cause;
  while (current) {
    const code = (current as { code?: unknown } | null | undefined)?.code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

export function requireWriteKeys(required: WriteKeys): void {
  const attempt = activeTransaction()?.writeAttempt;
  if (!attempt) throw new Error("Write keys require a transaction");
  assertKeysHeld(attempt, required);
}

export function currentWriteKeys(): ReadonlySet<string> | undefined {
  return activeTransaction()?.writeAttempt.keys;
}

export function isInDrizzleTransaction(): boolean {
  return activeTransaction() !== undefined;
}

export function runOutsideDrizzleTransaction<T>(operation: () => T): T {
  return transactionStorage.exit(operation);
}

export function runDetachedFromDrizzleTransaction<T>(start: () => T): T {
  return runOutsideWriteAttempts(() =>
    commandStorage.exit(() => runOutsideDrizzleTransaction(start)),
  );
}

export function runOutsideWrite<T>(operation: () => T): T {
  return runOutsideDrizzleTransaction(() => runOutsideEditConfirmation(operation));
}

async function dispatchAfterCommit(callbacks: Array<() => void | Promise<void>>): Promise<void> {
  const settled = await Promise.allSettled(
    callbacks.map((callback) => Promise.resolve().then(() => runOutsideWrite(callback))),
  );
  for (const result of settled)
    if (result.status === "rejected") warnAfterCommitFailed(result.reason);
}

function warnAfterCommitFailed(cause: unknown): void {
  process.emitWarning(`after-commit callback failed: ${String(cause)}`);
}

async function afterRollbackFailure(
  callbacks: Array<() => void | Promise<void>>,
  transactionCause: unknown,
): Promise<unknown> {
  const errors: unknown[] = [];
  for (const callback of [...callbacks].reverse()) {
    try {
      await runOutsideDrizzleTransaction(callback);
    } catch (cause) {
      errors.push(cause);
    }
  }
  return errors.length > 0
    ? new AggregateError(
        [transactionCause, ...errors],
        "Drizzle transaction and after-rollback callbacks failed",
      )
    : transactionCause;
}

export function restartsTransaction(cause: unknown): boolean {
  return (
    (cause instanceof WriteKeysMissing && isInDrizzleTransaction()) ||
    (isInCommandTransaction() && isRetryableTransactionError(cause))
  );
}
