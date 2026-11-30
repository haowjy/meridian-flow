import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { projects, users } from "@meridian/database/schema";

export async function seedThreadProject(
  db: Database,
  userId = crypto.randomUUID() as UserId,
  id = crypto.randomUUID() as ProjectId,
) {
  await db.insert(users).values(conformanceUserValues(userId, userId));
  await db.insert(projects).values({ id, userId, name: "Thread fixture", slug: "thread-fixture" });
  return { id, userId };
}
