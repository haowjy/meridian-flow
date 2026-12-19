import type { SpaceRole } from "@meridian/contracts/projects";
import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, idColumn, updatedAt } from "./_shared";
import { projects } from "./content";
import { users } from "./users";

export const spaceMembers = pgTable(
  "space_members",
  {
    spaceId: uuid("space_id")
      .$type<ProjectId>()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .$type<UserId>()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<SpaceRole>().notNull(),
    invitedBy: uuid("invited_by")
      .$type<UserId>()
      .references(() => users.id, { onDelete: "set null" }),
    personalDetachedAt: timestamp("personal_detached_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.spaceId, table.userId] }),
    index("space_members_user_idx").on(table.userId),
    uniqueIndex("space_members_owner_unique").on(table.spaceId).where(sql`${table.role} = 'owner'`),
    check("space_members_role_valid", sql`${table.role} IN ('read', 'comment', 'edit', 'owner')`),
  ],
);

export const spaceInvites = pgTable(
  "space_invites",
  {
    id: idColumn(),
    spaceId: uuid("space_id")
      .$type<ProjectId>()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    role: text("role").$type<Exclude<SpaceRole, "owner">>().notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    invitedEmail: text("invited_email"),
    createdBy: uuid("created_by")
      .$type<UserId>()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by")
      .$type<UserId>()
      .references(() => users.id, { onDelete: "set null" }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index("space_invites_space_idx").on(table.spaceId),
    check("space_invites_role_valid", sql`${table.role} IN ('read', 'comment', 'edit')`),
  ],
);
