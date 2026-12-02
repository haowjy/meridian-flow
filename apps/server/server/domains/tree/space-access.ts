import type { Database } from "@meridian/database";
import { projects } from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { isUuid } from "../../shared/uuid.js";

export function spaceAccessFor(userId: string) {
  return and(
    eq(projects.userId, userId as typeof projects.$inferSelect.userId),
    isNull(projects.deletedAt),
  );
}

export async function accessibleSpace(db: Database, userId: string, spaceId: string) {
  if (!isUuid(spaceId)) return null;
  const [space] = await currentDrizzleDb(db)
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.id, spaceId), spaceAccessFor(userId)));
  return space ?? null;
}
