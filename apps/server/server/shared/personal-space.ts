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

export async function ensurePersonalSpace(db: Database, userId: string) {
  const existing = await findPersonalSpace(db, userId);
  if (existing) return existing;
  return runInDrizzleTransaction(db, async () => {
    const tx = currentDrizzleDb(db);
    const [created] = await tx
      .insert(projects)
      .values({ userId: userId as UserId, name: "Personal", isPersonal: true })
      .onConflictDoNothing()
      .returning(identity);
    if (created) {
      // The project is not visible to any other writer until its No Work commits.
      await insertNoWork(tx, created.id, userId as UserId);
      return created;
    }
    const personal = await findPersonalSpace(tx, userId);
    if (!personal) throw new Error("Personal Space provisioning did not return a project");
    return personal;
  });
}

export const resolvePersonalSpace = ensurePersonalSpace;
