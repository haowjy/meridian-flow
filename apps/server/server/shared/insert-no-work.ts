import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { works } from "@meridian/database/schema";
import type { DrizzleDb } from "./drizzle-transaction.js";
export const NO_WORK_NAME = "No Work";

export async function insertNoWork(db: DrizzleDb, projectId: ProjectId, userId: UserId) {
  const [row] = await db
    .insert(works)
    .values({ projectId, createdByUserId: userId, name: NO_WORK_NAME, isNoWork: true })
    .returning();
  if (!row) throw new Error("Failed to create No Work");
  return row;
}
