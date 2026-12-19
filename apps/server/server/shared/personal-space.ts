import type { UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { projects } from "@meridian/database/schema";
import { type SQLWrapper, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDb,
  runInDrizzleTransaction,
} from "./drizzle-transaction.js";
import { insertNoWork } from "./insert-no-work.js";
import { issueSpaceSlug } from "./space-slugs.js";
import { isUuid } from "./uuid.js";

const identity = { id: projects.id, name: projects.name };

export function isPersonalSpaceFor(spaceId: SQLWrapper, userId: string) {
  if (!isUuid(userId)) return sql<boolean>`false`;
  return sql<boolean>`exists (select 1 from ${projects} as personal_space
    where personal_space.id = ${spaceId}
      and personal_space.user_id = ${userId}::uuid
      and personal_space.is_personal
      and personal_space.deleted_at is null)`;
}

export async function findPersonalSpace(db: DrizzleDb, userId: string) {
  const [row] = await currentDrizzleDb(db)
    .select(identity)
    .from(projects)
    .where(isPersonalSpaceFor(projects.id, userId));
  return row ?? null;
}

export async function createPersonalSpace(tx: DrizzleDb, userId: UserId) {
  const [created] = await tx
    .insert(projects)
    .values({ userId, name: "Personal", isPersonal: true })
    .onConflictDoNothing()
    .returning(identity);
  if (created) {
    await insertNoWork(tx, created.id, userId);
    await issueSpaceSlug(tx, created.id);
  }
  return created;
}

export async function ensurePersonalSpace(db: Database, userId: string) {
  return runInDrizzleTransaction(db, async () => {
    const tx = currentDrizzleDb(db);
    const personal =
      (await createPersonalSpace(tx, userId as UserId)) ?? (await findPersonalSpace(tx, userId));
    if (!personal) throw new Error("Personal Space provisioning did not return a project");
    return personal;
  });
}
