import {
  type MountMode,
  PERSONAL_SPACE_ALIAS,
  visibleMountedPath,
} from "@meridian/contracts/address";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { projects, spaceMounts, treeNodes } from "@meridian/database/schema";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { alias as tableAlias } from "drizzle-orm/pg-core";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { findPersonalSpace } from "../../shared/personal-space.js";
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
        ne(spaceMounts.targetSpaceId, spaceMounts.spaceId),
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
    nodeId: personal.id,
    alias: PERSONAL_SPACE_ALIAS,
    name: personal.name,
    targetSpaceId: personal.id,
    targetName: personal.name,
    mode: "edit" as const,
    writable: true,
  };
}

function mountAuthority(spaceId: string, mount: { targetSpaceId: string; alias: string }) {
  return mount.targetSpaceId === spaceId
    ? ({ kind: "contextual" } as const)
    : ({ kind: "mount", alias: mount.alias } as const);
}

export async function projectSpaceMounts(db: Database, spaceId: string, userId: string) {
  const [mounts, personal] = await Promise.all([
    activeSpaceMounts(db, spaceId, userId),
    findPersonalSpace(db, userId),
  ]);
  const builtIn = personal && personalMount(personal);
  return {
    mounts,
    personalMount: builtIn && mountAuthority(spaceId, builtIn).kind === "mount" ? builtIn : null,
  };
}

export async function contextSpaceMounts(db: Database, spaceId: string, userId: string) {
  const { mounts, personalMount } = await projectSpaceMounts(db, spaceId, userId);
  return personalMount ? [personalMount, ...mounts] : mounts;
}

export function mountAliasFor(
  mounts: readonly { targetSpaceId: string; alias: string }[] | undefined,
  targetSpaceId: string,
  path: string,
): string | null {
  if (!mounts || !visibleMountedPath(path)) return null;
  return mounts.find((mount) => mount.targetSpaceId === targetSpaceId)?.alias ?? null;
}

export async function resolveSpaceMount(
  db: Database,
  spaceId: string,
  userId: string,
  alias: string,
) {
  if (!alias) return null;
  if (alias === PERSONAL_SPACE_ALIAS) {
    if (!isUuid(userId)) return null;
    const [role, personal] = await Promise.all([
      readSpaceRole(db, spaceId, userId as UserId),
      findPersonalSpace(db, userId),
    ]);
    return role && personal ? resolveBinding(spaceId, personalMount(personal)) : null;
  }
  const [mount] = await activeSpaceMounts(db, spaceId, userId, alias);
  return mount ? resolveBinding(spaceId, mount, mount.nodeId) : null;
}

function resolveBinding(
  spaceId: string,
  mount: { targetSpaceId: ProjectId; alias: string; writable: boolean },
  nodeId?: DocumentId,
) {
  const authority = mountAuthority(spaceId, mount);
  const mode: MountMode = mount.writable ? "draftable" : "read";
  return {
    authority,
    targetSpaceId: mount.targetSpaceId,
    nodeId,
    fileMount: { kind: authority.kind === "contextual" ? "space" : "mount", mode } as const,
  };
}
