import type { SpaceRole } from "@meridian/contracts/projects";
import type { Database } from "@meridian/database";
import { projects } from "@meridian/database/schema";
import { and, eq } from "drizzle-orm";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { memberRoleSql, spaceAccessFor } from "../../shared/space-membership.js";
import { isUuid } from "../../shared/uuid.js";

export { spaceAccessFor } from "../../shared/space-membership.js";

export async function accessibleSpace(
  db: Database,
  userId: string,
  spaceId: string,
  minimum?: SpaceRole,
) {
  if (!isUuid(spaceId)) return null;
  const [space] = await currentDrizzleDb(db)
    .select({
      id: projects.id,
      name: projects.name,
      isPersonal: projects.isPersonal,
      role: memberRoleSql(projects.id, userId),
    })
    .from(projects)
    .where(and(eq(projects.id, spaceId), spaceAccessFor(userId, minimum)));
  return space ?? null;
}
