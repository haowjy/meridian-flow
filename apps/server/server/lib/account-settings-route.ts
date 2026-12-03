import { accountSettingsPatchSchema } from "@meridian/contracts/preferences";
import type { AccountSettings } from "@meridian/contracts/protocol";
import type { UserId } from "@meridian/contracts/runtime";
import { createError } from "nitro/h3";
import type { AccountSettingsRepository } from "../domains/preferences/index.js";
export function parseAccountSettingsPatch(raw: unknown): Partial<AccountSettings> {
  const parsed = accountSettingsPatchSchema.safeParse(raw);
  if (!parsed.success)
    throw createError({ statusCode: 400, message: "Invalid account preference" });
  return parsed.data;
}
export function handleGetAccountSettings(
  settings: AccountSettingsRepository,
  userId: UserId,
): Promise<AccountSettings> {
  return settings.read(userId);
}
export function handlePatchAccountSettings(
  settings: AccountSettingsRepository,
  userId: UserId,
  patch: Partial<AccountSettings>,
): Promise<AccountSettings> {
  return settings.update(userId, patch);
}
