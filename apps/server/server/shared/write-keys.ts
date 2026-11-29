import { AsyncLocalStorage } from "node:async_hooks";
import { type SQL, sql } from "drizzle-orm";
import type { DrizzleDatabase, DrizzleTransaction } from "./drizzle-transaction.js";

export type WriteKeys = {
  projects?: readonly string[];
  accounts?: readonly string[];
};

export type WriteTransaction = { label: string; writeKeys?: WriteKeys };

export const writeKeysEnabled = process.env.WRITE_KEYS === "1";

export function namesOfWriteKeys({ projects, accounts }: WriteKeys = {}): string[] {
  return [
    ...new Set([
      ...(projects ?? []).map((id) => `project:${id.toLowerCase()}`),
      ...(accounts ?? []).map((id) => `account:${id.toLowerCase()}`),
    ]),
  ].sort();
}

export class WriteKeysMissing extends Error {
  constructor(readonly keys: readonly string[]) {
    super(`Transaction missing write keys: ${keys.join(", ")}`);
  }
}

export type WriteKeyAttempt = {
  label: string;
  keys: ReadonlySet<string>;
  missing: Set<string>;
  open: boolean;
};

const held = new AsyncLocalStorage<readonly WriteKeyAttempt[]>();
const tails = new Map<string, Promise<void>>();
const waiting = new Map<string, number>();

export function queuedWriteKeyCount(key: string): number {
  return waiting.get(key) ?? 0;
}

export function assertKeysHeld(attempt: WriteKeyAttempt, required: WriteKeys | undefined): void {
  const missing = namesOfWriteKeys(required).filter((key) => !attempt.keys.has(key));
  if (!missing.length) return;
  for (const key of missing) attempt.missing.add(key);
  throw new WriteKeysMissing(missing);
}

export function assertNoOverlappingWrite(label: string, keys: ReadonlySet<string>): void {
  for (const parent of held.getStore() ?? []) {
    if (!parent.open) continue;
    const overlap = [...keys].filter((key) => parent.keys.has(key));
    if (overlap.length) {
      throw new Error(
        `${label} cannot take write keys held by ${parent.label}: ${overlap.join(", ")}`,
      );
    }
  }
}

async function enqueue(keys: ReadonlySet<string>): Promise<() => void> {
  const releases: Array<() => void> = [];
  for (const key of keys) {
    const previous = tails.get(key);
    let resolve!: () => void;
    const promise = new Promise<void>((release) => {
      resolve = release;
    });
    tails.set(key, promise);
    releases.push(() => {
      if (tails.get(key) === promise) tails.delete(key);
      resolve();
    });
    if (previous) {
      waiting.set(key, queuedWriteKeyCount(key) + 1);
      await previous;
      const remaining = queuedWriteKeyCount(key) - 1;
      if (remaining) waiting.set(key, remaining);
      else waiting.delete(key);
    }
  }
  return () => {
    for (const release of releases) release();
  };
}

export function writeKeyId(name: SQL): SQL {
  return sql`hashtextextended('meridian:write-key:' || ${name}, 1947::bigint)`;
}

async function takeWriteKeys(tx: DrizzleTransaction, keys: ReadonlySet<string>): Promise<void> {
  const names = [...keys];
  await tx.execute(sql`
    select pg_advisory_xact_lock(${writeKeyId(sql`name`)})
    from (values ${sql.join(
      names.map((name) => sql`(${name}::text)`),
      sql`, `,
    )}) as keys(name)
    order by name collate "C"`);
}

type WriteKeyLog = {
  transactionLabel: string;
  writeKeys: string[];
  queueWaitMs: number;
  postgresWaitMs: number | null;
  holdMs: number | null;
  poolConnectionsInUse?: number;
  missingKeyRerun: boolean;
  outcome: "commit" | "rollback" | "missing_keys";
  errorCode: string | null;
};

let logAttempt: ((payload: WriteKeyLog) => void) | undefined;

export function bindWriteKeyLog(log: (payload: WriteKeyLog) => void): void {
  logAttempt = log;
}

export async function withWriteKeys<T>(
  db: DrizzleDatabase,
  attempt: WriteKeyAttempt,
  missingKeyRerun: boolean,
  run: (beforeBody: (tx: DrizzleTransaction) => Promise<void>) => Promise<T>,
  sqlState: (error: unknown) => string | null,
): Promise<T> {
  const { label, keys } = attempt;
  const queuedAt = performance.now();
  const release =
    keys.size && !(process.env.NODE_ENV === "test" && process.env.WRITE_KEYS_NO_QUEUE === "1")
      ? await enqueue(keys)
      : undefined;
  const queueWaitMs = release ? performance.now() - queuedAt : 0;
  let lockStarted: number | undefined;
  let acquiredAt: number | undefined;
  let poolConnectionsInUse: number | undefined;
  let state: string | null = null;
  let outcome: WriteKeyLog["outcome"] = "commit";
  try {
    return await held.run([...(held.getStore() ?? []), attempt], () =>
      run(async (tx) => {
        if (!keys.size) return;
        lockStarted = performance.now();
        await takeWriteKeys(tx, keys);
        acquiredAt = performance.now();
        poolConnectionsInUse = db.$client?.stats?.leased;
      }),
    );
  } catch (cause) {
    state = sqlState(cause);
    outcome = attempt.missing.size ? "missing_keys" : "rollback";
    throw cause;
  } finally {
    const finishedAt = performance.now();
    attempt.open = false;
    release?.();
    if (keys.size || state === "40P01" || state === "40001" || outcome === "missing_keys")
      logAttempt?.({
        transactionLabel: label,
        writeKeys: [...keys],
        queueWaitMs,
        postgresWaitMs: lockStarted === undefined ? null : (acquiredAt ?? finishedAt) - lockStarted,
        holdMs: acquiredAt === undefined ? null : finishedAt - acquiredAt,
        poolConnectionsInUse,
        missingKeyRerun,
        outcome,
        errorCode: state,
      });
  }
}
