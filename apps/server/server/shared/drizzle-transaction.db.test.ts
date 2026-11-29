import { createDb } from "@meridian/database";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { closeTestDatabase } from "../test-support/drizzle-reset.js";
import {
  currentDrizzleDb,
  runInCommandTransaction,
  runInDrizzleTransaction,
  sqlState,
} from "./drizzle-transaction.js";

const RUN = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

if (!RUN || !DATABASE_URL) describe.skip("ambient transaction scope (postgres)", () => {});
else
  describe("ambient transaction scope (postgres)", () => {
    it("commits both commands after PostgreSQL detects opposite lock order", async () => {
      const db = createDb(DATABASE_URL, { max: 2 });
      let release!: () => void;
      const locked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const deadlocks: string[] = [];
      let arrivals = 0;
      const command = (first: number, second: number) =>
        runInCommandTransaction(db, async () => {
          const tx = currentDrizzleDb(db);
          try {
            await tx.execute(sql`set local statement_timeout = '4s'`);
            await tx.execute(sql`select pg_advisory_xact_lock(1915, ${first})`);
            if (++arrivals === 2) release();
            await locked;
            await tx.execute(sql`select pg_advisory_xact_lock(1915, ${second})`);
            return first;
          } catch (error) {
            release();
            const state = sqlState(error);
            if (state === "40P01") deadlocks.push(state);
            throw error;
          }
        });

      try {
        expect(await Promise.allSettled([command(1, 2), command(2, 1)])).toEqual([
          { status: "fulfilled", value: 1 },
          { status: "fulfilled", value: 2 },
        ]);
        expect(deadlocks).toEqual(["40P01"]);
      } finally {
        await closeTestDatabase(db);
      }
    });

    it("refuses a rejected fan-out's late query instead of running it in the next transaction", async () => {
      const db = createDb(DATABASE_URL, { max: 1 });
      try {
        let late: Promise<unknown> = Promise.resolve();
        await expect(
          runInDrizzleTransaction(db, async () => {
            late = wait(50).then(() =>
              currentDrizzleDb(db).execute(sql`select current_setting('probe.owner', true)`),
            );
            await Promise.all([Promise.reject(new Error("guard failed")), late]);
          }),
        ).rejects.toThrow("guard failed");
        const next = runInDrizzleTransaction(db, async () => {
          await currentDrizzleDb(db).execute(sql`select set_config('probe.owner', 'next', true)`);
          await wait(100);
          return currentDrizzleDb(db).execute(sql`select 1`);
        });
        await expect(late).rejects.toThrow("Database work ran after its transaction ended");
        await expect(next).resolves.toBeDefined();
      } finally {
        await db.close();
      }
    });
  });
