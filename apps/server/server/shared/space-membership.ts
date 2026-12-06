import type { SpaceRole } from "@meridian/contracts/projects";
import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { projects, spaceMembers } from "@meridian/database/schema";
import { and, eq, inArray, isNull, type SQLWrapper, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "./drizzle-transaction.js";
import { getToolReadCache } from "./tool-read-cache.js";
import { isUuid } from "./uuid.js";

const ranks = { read: 0, comment: 1, edit: 2, owner: 3 } satisfies Record<SpaceRole, number>;
export function hasSpaceRole(role: SpaceRole | null, minimum: SpaceRole): boolean {
  return role !== null && ranks[role] >= ranks[minimum];
}

export function memberRoleSql(spaceId: SQLWrapper, userId: string) {
  if (!isUuid(userId)) return sql<SpaceRole | null>`null`;
  return sql<SpaceRole | null>`(select role from ${spaceMembers}
    where ${spaceMembers.spaceId} = ${spaceId} and ${spaceMembers.userId} = ${userId})`;
}

export function spaceAccessFor(userId: string, minimum: SpaceRole = "read") {
  const roles = (Object.keys(ranks) as SpaceRole[]).filter((role) => hasSpaceRole(role, minimum));
  return and(isNull(projects.deletedAt), inArray(memberRoleSql(projects.id, userId), roles));
}

export async function readSpaceRole(db: DrizzleDb, spaceId: string, userId: UserId) {
  if (!isUuid(spaceId)) return null;
  const cache = getToolReadCache()?.spaceRoles;
  const key = `${spaceId}\0${userId}`;
  if (cache) {
    const existing = cache.get(key);
    if (existing) return existing;
    const pending = currentDrizzleDb(db)
      .select({ role: spaceMembers.role })
      .from(spaceMembers)
      .innerJoin(projects, eq(projects.id, spaceMembers.spaceId))
      .where(
        and(
          eq(projects.id, spaceId as ProjectId),
          eq(spaceMembers.userId, userId),
          isNull(projects.deletedAt),
        ),
      )
      .then(
        ([row]) => row?.role ?? null,
        (cause) => {
          cache.delete(key);
          throw cause;
        },
      );
    cache.set(key, pending);
    return pending;
  }
  const [row] = await currentDrizzleDb(db)
    .select({ role: spaceMembers.role })
    .from(spaceMembers)
    .innerJoin(projects, eq(projects.id, spaceMembers.spaceId))
    .where(
      and(
        eq(projects.id, spaceId as ProjectId),
        eq(spaceMembers.userId, userId),
        isNull(projects.deletedAt),
      ),
    );
  return row?.role ?? null;
}
