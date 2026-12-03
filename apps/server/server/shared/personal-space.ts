import type { UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { projects } from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDb,
  runInDrizzleTransaction,
} from "./drizzle-transaction.js";
import { insertNoWork } from "./insert-no-work.js";

const identity = { id: projects.id, name: projects.name };

export async function findPersonalSpace(db: DrizzleDb, userId: string) {
  const [row] = await currentDrizzleDb(db)
    .select(identity)
    .from(projects)
    .where(
      and(
        eq(projects.userId, userId as UserId),
        eq(projects.isPersonal, true),
        isNull(projects.deletedAt),
      ),
    );
  return row ?? null;
}

export async function createPersonalSpace(tx: DrizzleDb, userId: UserId) {
  const [created] = await tx
    .insert(projects)
    .values({ userId, name: "Personal", isPersonal: true })
    .onConflictDoNothing()
    .returning(identity);
  if (created) await insertNoWork(tx, created.id, userId);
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
