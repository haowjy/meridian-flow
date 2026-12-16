import type { SpaceRole } from "@meridian/contracts/projects";
import type { ThreadVisibility } from "@meridian/contracts/threads";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { memberRoleSql } from "./space-membership.js";
import { isUuid } from "./uuid.js";

export type VisibilityViewer = {
  role: SpaceRole | null | undefined;
  userId: string;
};

export type ChatVisibilityTarget = {
  visibility?: ThreadVisibility;
  createdByUserId: string;
};

export function canViewWork(role: SpaceRole | null | undefined): role is SpaceRole {
  return role != null;
}

export function canViewDraft(role: SpaceRole | null | undefined): role is SpaceRole {
  return role != null;
}

export function canViewChat(viewer: VisibilityViewer, chat: ChatVisibilityTarget): boolean {
  if (!viewer.role) return false;
  return chat.visibility === "space" || chat.createdByUserId === viewer.userId;
}

export function spaceMemberSql(spaceId: SQLWrapper, userId: string): SQL {
  return sql`${memberRoleSql(spaceId, userId)} IS NOT NULL`;
}

export function chatVisibleSql(
  viewer: { role: SQLWrapper; userId: string },
  chat: {
    visibility: SQLWrapper;
    createdByUserId: SQLWrapper;
  },
): SQL {
  const isCreator = isUuid(viewer.userId)
    ? sql`${chat.createdByUserId} = ${viewer.userId}::uuid`
    : sql`FALSE`;
  return sql`(${viewer.role} IS NOT NULL AND (${chat.visibility} = 'space' OR ${isCreator}))`;
}

export function chatVisibleToSql(
  spaceId: SQLWrapper,
  userId: string,
  chat: {
    visibility: SQLWrapper;
    createdByUserId: SQLWrapper;
  },
): SQL {
  return chatVisibleSql({ role: memberRoleSql(spaceId, userId), userId }, chat);
}
