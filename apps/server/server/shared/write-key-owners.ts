import { documents, drafts, threads, works } from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "./drizzle-transaction.js";
import type { WriteKeys } from "./write-keys.js";

export async function documentWriteKeys(db: DrizzleDb, id: string): Promise<WriteKeys> {
  const [owner] = await currentDrizzleDb(db)
    .select({ projectId: documents.projectId, userId: documents.userId })
    .from(documents)
    .where(eq(documents.id, id));
  if (owner?.projectId) return { projects: [owner.projectId] };
  if (owner?.userId) return { accounts: [owner.userId] };
  return {};
}

export async function projectWriteKeys(
  db: DrizzleDb,
  owner: "draft" | "work" | "thread",
  id: string,
): Promise<WriteKeys> {
  const table = { draft: drafts, work: works, thread: threads }[owner];
  const [row] = await currentDrizzleDb(db)
    .select({ projectId: table.projectId })
    .from(table)
    .where(eq(table.id, id as never));
  return row ? { projects: [row.projectId] } : {};
}
