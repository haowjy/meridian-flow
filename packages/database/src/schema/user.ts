import type { UserId } from "@meridian/contracts";
import type { AccountAppearancePreferences } from "@meridian/contracts/preferences";
import { pgTable, uuid } from "drizzle-orm/pg-core";
import { createdAt, jsonbDefault, updatedAt } from "./_shared";
import { users } from "./users";

export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .$type<UserId>()
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  preferences: jsonbDefault("preferences").$type<Partial<AccountAppearancePreferences>>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
