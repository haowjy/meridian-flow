import { createHash } from "node:crypto";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { threadGivenAddresses, threads } from "@meridian/database/schema";
import { and, eq } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { canonicalWebAddress } from "../../../shared/web-address.js";
import type { GivenAddresses } from "../ports/web.js";

const hash = (url: string) => createHash("sha256").update(url).digest("hex");

export function createDrizzleGivenAddresses(db: Database): GivenAddresses {
  const lineageOf = (threadId: string) =>
    currentDrizzleDb(db)
      .select({ id: threads.rootThreadId })
      .from(threads)
      .where(eq(threads.id, threadId as ThreadId));

  return {
    async add(threadId, urls) {
      const canonical = new Set(urls.map(canonicalWebAddress).filter((url) => url !== null));
      if (canonical.size === 0) return;
      const [lineage] = await lineageOf(threadId);
      if (!lineage) throw new Error(`Thread not found: ${threadId}`);
      const values = [...canonical].map((url) => ({
        rootThreadId: lineage.id,
        addressHash: hash(url),
        url,
      }));
      for (let offset = 0; offset < values.length; offset += 1_000) {
        await currentDrizzleDb(db)
          .insert(threadGivenAddresses)
          .values(values.slice(offset, offset + 1_000))
          .onConflictDoNothing();
      }
    },
    async find(threadId, url) {
      const [row] = await currentDrizzleDb(db)
        .select({ url: threadGivenAddresses.url })
        .from(threadGivenAddresses)
        .where(
          and(
            eq(threadGivenAddresses.rootThreadId, lineageOf(threadId)),
            eq(threadGivenAddresses.addressHash, hash(url)),
            eq(threadGivenAddresses.url, url),
          ),
        );
      return row?.url ?? null;
    },
  };
}
