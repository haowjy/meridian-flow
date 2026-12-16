import type { DraftId } from "@meridian/contracts";
import type { SpaceRole } from "@meridian/contracts/projects";
import type { ThreadVisibility } from "@meridian/contracts/threads";
import { inArray, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { memberRoleSql } from "./space-membership.js";
import { isUuid } from "./uuid.js";

// Roles allowed to see named Works and drafts. Excluding a future "live-only"
// role here hides Works, drafts, and chats bound to them without editing callers.
const WORK_VISIBLE_ROLES: readonly SpaceRole[] = ["read", "comment", "edit", "owner"];
const DRAFT_VISIBLE_ROLES: readonly SpaceRole[] = ["read", "comment", "edit", "owner"];

export type VisibilityViewer = {
  role: SpaceRole | null | undefined;
  userId: string;
};

export type ChatVisibilityTarget = {
  visibility?: ThreadVisibility;
  createdByUserId: string;
  draftId?: DraftId | null;
};

export function canViewWork(role: SpaceRole | null | undefined): boolean {
  return role != null && WORK_VISIBLE_ROLES.includes(role);
}

export function canViewDraft(role: SpaceRole | null | undefined): boolean {
  return role != null && DRAFT_VISIBLE_ROLES.includes(role);
}

export function canViewChat(viewer: VisibilityViewer, chat: ChatVisibilityTarget): boolean {
  if (!viewer.role) return false;
  if (chat.draftId != null && !canViewDraft(viewer.role)) return false;
  return chat.visibility === "space" || chat.createdByUserId === viewer.userId;
}

export function workVisibleRoleSql(role: SQLWrapper): SQL {
  return inArray(role, [...WORK_VISIBLE_ROLES]);
}

export function workVisibleToSql(spaceId: SQLWrapper, userId: string): SQL {
  return workVisibleRoleSql(memberRoleSql(spaceId, userId));
}

export function draftVisibleRoleSql(role: SQLWrapper): SQL {
  return inArray(role, [...DRAFT_VISIBLE_ROLES]);
}

export function draftVisibleToSql(spaceId: SQLWrapper, userId: string): SQL {
  return draftVisibleRoleSql(memberRoleSql(spaceId, userId));
}

export function chatVisibleSql(
  viewer: { role: SQLWrapper; userId: string },
  chat: {
    visibility: SQLWrapper;
    createdByUserId: SQLWrapper;
    draftId?: SQLWrapper;
  },
): SQL {
  const isCreator = isUuid(viewer.userId)
    ? sql`${chat.createdByUserId} = ${viewer.userId}::uuid`
    : sql`FALSE`;
  const draftCheck = chat.draftId
    ? sql` AND (${chat.draftId} IS NULL OR ${draftVisibleRoleSql(viewer.role)})`
    : sql``;
  return sql`(${viewer.role} IS NOT NULL${draftCheck} AND (${chat.visibility} = 'space' OR ${isCreator}))`;
}

export function chatVisibleToSql(
  spaceId: SQLWrapper,
  userId: string,
  chat: {
    visibility: SQLWrapper;
    createdByUserId: SQLWrapper;
    draftId?: SQLWrapper;
  },
): SQL {
  return chatVisibleSql({ role: memberRoleSql(spaceId, userId), userId }, chat);
}
