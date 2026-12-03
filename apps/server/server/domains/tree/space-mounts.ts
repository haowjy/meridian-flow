import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import type { UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { projects, spaceMounts, treeNodes } from "@meridian/database/schema";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { alias as tableAlias } from "drizzle-orm/pg-core";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { findPersonalSpace, resolvePersonalSpace } from "../../shared/personal-space.js";
import { hasSpaceRole, memberRoleSql, readSpaceRole } from "../../shared/space-membership.js";
import { isUuid } from "../../shared/uuid.js";
import { spaceAccessFor } from "./space-access.js";

export async function activeSpaceMounts(
  db: Database,
  spaceId: string,
  userId: string,
  alias?: string,
) {
  const consuming = tableAlias(projects, "consuming");
  const rows = await currentDrizzleDb(db)
    .select({
      nodeId: spaceMounts.nodeId,
      alias: treeNodes.segment,
      name: treeNodes.name,
      targetSpaceId: spaceMounts.targetSpaceId,
      targetName: projects.name,
      mode: spaceMounts.mode,
      consumingRole: memberRoleSql(consuming.id, userId),
      targetRole: memberRoleSql(projects.id, userId),
    })
    .from(spaceMounts)
    .innerJoin(treeNodes, eq(treeNodes.id, spaceMounts.nodeId))
    .innerJoin(consuming, eq(consuming.id, spaceMounts.spaceId))
    .innerJoin(projects, eq(projects.id, spaceMounts.targetSpaceId))
    .where(
      and(
        eq(spaceMounts.spaceId, spaceId as typeof spaceMounts.$inferSelect.spaceId),
        eq(treeNodes.kind, "mount"),
        isNull(treeNodes.trashRecord),
        spaceAccessFor(userId),
        isNull(consuming.deletedAt),
        sql`${memberRoleSql(consuming.id, userId)} is not null`,
        alias === undefined ? undefined : eq(treeNodes.segment, alias),
      ),
    )
    .orderBy(asc(treeNodes.segment));
  return rows.flatMap(({ consumingRole, targetRole, ...row }) =>
    row.alias === null
      ? []
      : [
          {
            ...row,
            alias: row.alias,
            writable:
              row.mode === "edit" &&
              hasSpaceRole(consumingRole, "edit") &&
              hasSpaceRole(targetRole, "edit"),
          },
        ],
  );
}

function personalMount(personal: NonNullable<Awaited<ReturnType<typeof findPersonalSpace>>>) {
  return {
    alias: PERSONAL_SPACE_ALIAS,
    targetSpaceId: personal.id,
    targetName: personal.name,
    mode: "edit" as const,
    writable: true,
    nodeId: undefined,
  };
}

export async function contextSpaceMounts(
  db: Database,
  spaceId: string,
  userId: string,
  options?: { provisionPersonal: boolean },
) {
  const [mounts, personal] = await Promise.all([
    activeSpaceMounts(db, spaceId, userId),
    options?.provisionPersonal ? resolvePersonalSpace(db, userId) : findPersonalSpace(db, userId),
  ]);
  return personal ? [personalMount(personal), ...mounts] : mounts;
}

export async function resolveSpaceMount(
  db: Database,
  spaceId: string,
  userId: string,
  alias: string,
) {
  if (alias === PERSONAL_SPACE_ALIAS) {
    if (!isUuid(userId) || !(await readSpaceRole(db, spaceId, userId as UserId))) return null;
    return personalMount(await resolvePersonalSpace(db, userId));
  }
  return alias ? ((await activeSpaceMounts(db, spaceId, userId, alias))[0] ?? null) : null;
}
