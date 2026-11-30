import { describe, expect, it } from "vitest";
import {
  deferUntilDrizzleRollback,
  runAfterDrizzleCommit,
  runInCommandTransaction,
  runInDrizzleTransaction,
  runOutsideDrizzleTransaction,
} from "./drizzle-transaction.js";
import { WriteKeysMissing } from "./write-keys.js";

const P = "11111111-1111-1111-1111-111111111111";
const Q = "22222222-2222-2222-2222-222222222222";
const R = "33333333-3333-3333-3333-333333333333";

function fakeDb() {
  const tx = { execute: async () => {}, transaction: (fn: (tx: unknown) => unknown) => fn(tx) };
  const committed: number[] = [];
  let attempts = 0;
  const db = {
    $client: {},
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const attempt = ++attempts;
      const result = await fn(tx);
      committed.push(attempt);
      return result;
    },
  };
  // biome-ignore lint/suspicious/noExplicitAny: the runner only needs transaction() and $client
  return { db: db as any, committed };
}

const joinWith = (db: ReturnType<typeof fakeDb>["db"], projects: string[]) =>
  runInDrizzleTransaction(db, { label: "inner", writeKeys: { projects } }, async () => "joined");

describe("transaction runner", () => {
  it("reruns a command with the union of keys and discards the first attempt", async () => {
    const { db, committed } = fakeDb();
    const ran: string[] = [];
    let attempt = 0;
    const result = await runInCommandTransaction(
      db,
      { label: "command.x", writeKeys: { projects: [P] } },
      async () => {
        const mine = ++attempt;
        runAfterDrizzleCommit(() => void ran.push(`commit ${mine}`));
        await joinWith(db, [Q]);
        return mine;
      },
    );
    expect(result).toBe(2);
    expect(committed).toEqual([2]);
    expect(ran).toEqual(["commit 2"]);
  });

  it("reruns again when the second miss adds a new key", async () => {
    const { db, committed } = fakeDb();
    let attempt = 0;
    const run = runInCommandTransaction(
      db,
      { label: "command.x", writeKeys: { projects: [P] } },
      async () => joinWith(db, attempt++ === 0 ? [P, Q] : [P, Q, R]),
    );
    await expect(run).resolves.toBe("joined");
    expect(committed).toEqual([3]);
  });

  it("surfaces a miss that adds no new key to the command's caller", async () => {
    const { db, committed } = fakeDb();
    const miss = new WriteKeysMissing([`project:${Q}`]);
    const run = runInCommandTransaction(
      db,
      { label: "command.x", writeKeys: { projects: [P] } },
      async () => {
        await joinWith(db, [Q]);
        throw miss;
      },
    );
    await expect(run).rejects.toBe(miss);
    expect(committed).toEqual([]);
  });

  it("never reruns a plain root, even when its body swallows the error", async () => {
    const { db, committed } = fakeDb();
    let attempts = 0;
    const run = runInDrizzleTransaction(
      db,
      { label: "plain", writeKeys: { projects: [P] } },
      async () => {
        attempts++;
        await joinWith(db, [Q]).catch(() => {});
      },
    );
    await expect(run).rejects.toBeInstanceOf(WriteKeysMissing);
    expect(attempts).toBe(1);
    expect(committed).toEqual([]);
  });

  it("releases keys when a transaction throws, so a queued waiter proceeds", async () => {
    const { db } = fakeDb();
    const keys = { projects: ["44444444-4444-4444-4444-444444444444"] };
    let fail!: () => void;
    const hold = new Promise<void>((_, reject) => {
      fail = () => reject(new Error("boom"));
    });
    const first = runInDrizzleTransaction(db, { label: "first", writeKeys: keys }, () => hold);
    const waiter = runInDrizzleTransaction(
      db,
      { label: "waiter", writeKeys: keys },
      async () => "ran",
    );
    fail();
    await expect(first).rejects.toThrow("boom");
    const checkpoint = new Promise<string>((resolve) =>
      setImmediate(() => resolve("key was not released")),
    );
    await expect(Promise.race([waiter, checkpoint])).resolves.toBe("ran");
  });

  it("rejects a keyed root opened while another root on the chain is open", async () => {
    const { db } = fakeDb();
    const nested = runInDrizzleTransaction(
      db,
      { label: "outer", writeKeys: { projects: [P] } },
      () =>
        runOutsideDrizzleTransaction(() =>
          runInDrizzleTransaction(
            db,
            { label: "child", writeKeys: { projects: [Q] } },
            async () => 1,
          ),
        ),
    );
    await expect(nested).rejects.toThrow(/child.*outer/);
  });

  it("retries a deadlocked command whose after-rollback callback fails", async () => {
    const { db, committed } = fakeDb();
    let attempt = 0;
    const result = await runInCommandTransaction(db, async () => {
      const mine = ++attempt;
      deferUntilDrizzleRollback(() => {
        throw new Error("rollback callback failed");
      });
      if (mine === 1) throw Object.assign(new Error("deadlock"), { code: "40P01" });
      return "ok";
    });
    expect(result).toBe("ok");
    expect(committed).toEqual([2]);
  });
});
