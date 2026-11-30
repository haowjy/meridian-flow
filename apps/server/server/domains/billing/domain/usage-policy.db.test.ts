import { setImmediate } from "node:timers/promises";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { users } from "@meridian/database/schema";
import { expect, it } from "vitest";
import { runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import { useCommittedThreadDatabase } from "../../../test-support/drizzle-reset.js";
import { createDrizzleCreditLedger } from "../adapters/drizzle/credit-ledger.js";
import { createBillingUsagePolicy } from "./usage-policy.js";

const db = useCommittedThreadDatabase();

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("keeps a second call waiting until the first debit commits, then refuses it", async ({
  onTestFinished,
}) => {
  const userId = crypto.randomUUID();
  await db.insert(users).values(conformanceUserValues(userId, "usage-policy"));
  const ledger = createDrizzleCreditLedger(db);
  await ledger.grant({
    userId,
    source: "free",
    amountMillicredits: "100",
    reason: `free_tier_${userId}_test`,
  });

  const debitWritten = deferred();
  const allowCommit = deferred();
  onTestFinished(() => allowCommit.resolve());
  const competingRead = deferred<string>();
  let watchBalance = false;
  const policy = createBillingUsagePolicy({
    ...ledger,
    debit: (input) =>
      runInDrizzleTransaction(db, async () => {
        const result = await ledger.debit(input);
        debitWritten.resolve();
        await allowCommit.promise;
        return result;
      }),
    async getBalance(input) {
      const balance = await ledger.getBalance(input);
      if (watchBalance) competingRead.resolve(balance);
      return balance;
    },
  });
  const owner = { userId, rootThreadId: "root", threadId: "thread", turnId: "turn" };
  const settle = await policy.reserve({ ...owner, usageEventId: "first-call" }, 125n);
  if (!settle) throw new Error("First call was refused");
  const debit = settle("125");
  try {
    await Promise.race([
      debitWritten.promise,
      debit.then(() => {
        throw new Error("First debit settled without reaching the commit gate");
      }),
    ]);
    watchBalance = true;
    const second = policy.reserve({ ...owner, usageEventId: "second-call" }, 125n);
    // Let the admission decision run after the real balance read, with commit still paused.
    const beforeCommit = await Promise.race([
      second.then((admission) => (admission ? "admitted" : "refused")),
      competingRead.promise.then((balance) => setImmediate({ waitingWithBalance: balance })),
    ]);
    expect(beforeCommit).toEqual({ waitingWithBalance: "100" });

    allowCommit.resolve();
    await expect(second).resolves.toBeNull();
    await expect(ledger.getBalance({ userId })).resolves.toBe("-25");
  } finally {
    allowCommit.resolve();
    await debit;
  }
});
