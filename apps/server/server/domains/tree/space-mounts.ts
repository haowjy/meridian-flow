import type { Database } from "@meridian/database";
import { projects, spaceMounts, treeNodes } from "@meridian/database/schema";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { alias as tableAlias } from "drizzle-orm/pg-core";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { hasSpaceRole, memberRoleSql } from "../../shared/space-membership.js";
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

export async function resolveSpaceMount(
  db: Database,
  spaceId: string,
  userId: string,
  alias: string,
) {
  return alias ? ((await activeSpaceMounts(db, spaceId, userId, alias))[0] ?? null) : null;
}
