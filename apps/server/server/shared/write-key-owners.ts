import { documents, drafts, threads, works } from "@meridian/database/schema";
import { eq, inArray } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "./drizzle-transaction.js";
import type { WriteKeys } from "./write-keys.js";

export function keysForOwner({
  projectId,
  userId,
}: {
  projectId: string | null;
  userId: string | null;
}): WriteKeys {
  if (projectId) return { projects: [projectId] };
  if (userId) return { accounts: [userId] };
  throw new Error("Document has no owner");
}

export async function documentWriteKeys(
  db: DrizzleDb,
  ids: string | readonly string[],
): Promise<WriteKeys> {
  if (ids.length === 0) return {};
  const owners = await currentDrizzleDb(db)
    .select({ projectId: documents.projectId, userId: documents.userId })
    .from(documents)
    .where(typeof ids === "string" ? eq(documents.id, ids) : inArray(documents.id, ids));
  return {
    projects: owners.flatMap(({ projectId }) => (projectId ? [projectId] : [])),
    accounts: owners.flatMap(({ projectId, userId }) => (!projectId && userId ? [userId] : [])),
  };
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
