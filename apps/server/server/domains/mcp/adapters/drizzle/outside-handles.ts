import { formatOutsideChatHandle } from "@meridian/contracts/handles";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { outsideHandles } from "@meridian/database/schema";
import { eq, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../../shared/drizzle-transaction.js";
import type { OutsideHandles } from "../../ports/outside-handles.js";

const MAX_ATTEMPTS = 20;

export function createDrizzleOutsideHandles(db: Database): OutsideHandles {
  return {
    async record({ slug, ref, threadId }) {
      const bare = formatOutsideChatHandle(slug, ref);
      const [inserted] = await currentDrizzleDb(db)
        .insert(outsideHandles)
        .values({ handle: bare, threadId })
        .onConflictDoNothing({ target: outsideHandles.handle })
        .returning({ handle: outsideHandles.handle });
      if (inserted) return inserted.handle;

      const prefix = `${slug}~`;
      const suffix = `/${ref}`;
      let nextTwin = 2;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const rows = await currentDrizzleDb(db)
          .select({ handle: outsideHandles.handle })
          .from(outsideHandles)
          .where(sql`${outsideHandles.handle} LIKE ${`${prefix}%${suffix}`}`);
        for (const row of rows) {
          if (!row.handle.startsWith(prefix) || !row.handle.endsWith(suffix)) continue;
          const middle = row.handle.slice(prefix.length, -suffix.length);
          if (/^[1-9][0-9]{0,8}$/.test(middle)) {
            nextTwin = Math.max(nextTwin, Number(middle) + 1);
          }
        }
        const candidate = formatOutsideChatHandle(slug, ref, nextTwin);
        const [twinRow] = await currentDrizzleDb(db)
          .insert(outsideHandles)
          .values({ handle: candidate, threadId })
          .onConflictDoNothing({ target: outsideHandles.handle })
          .returning({ handle: outsideHandles.handle });
        if (twinRow) return twinRow.handle;
        nextTwin++;
      }
      throw new Error(`No outside handle recorded for ${bare} after ${MAX_ATTEMPTS} attempts`);
    },

    async resolve(handle) {
      const [row] = await currentDrizzleDb(db)
        .select({ threadId: outsideHandles.threadId })
        .from(outsideHandles)
        .where(eq(outsideHandles.handle, handle));
      return (row?.threadId as ThreadId | undefined) ?? null;
    },
  };
}
