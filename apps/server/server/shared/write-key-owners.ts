import type { ProjectId, ThreadId } from "@meridian/contracts/runtime";
import { documents, threads } from "@meridian/database/schema";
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

export async function threadProjectId(db: DrizzleDb, id: ThreadId): Promise<ProjectId | undefined> {
  const [row] = await currentDrizzleDb(db)
    .select({ projectId: threads.projectId })
    .from(threads)
    .where(eq(threads.id, id));
  return row?.projectId;
}
