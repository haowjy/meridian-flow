import { accountSettingsPatchSchema } from "@meridian/contracts/preferences";
import type { AccountSettings } from "@meridian/contracts/protocol";
import type { UserId } from "@meridian/contracts/runtime";
import { createError } from "nitro/h3";
import type { AccountSettingsRepository } from "../domains/preferences/index.js";
import type { TelemetrySink } from "../domains/telemetry/index.js";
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
export async function handlePatchAccountSettings(
  settings: AccountSettingsRepository,
  userId: UserId,
  patch: Partial<AccountSettings>,
  rawTelemetrySink?: TelemetrySink,
): Promise<AccountSettings> {
  if (patch.telemetryEnabled !== undefined && rawTelemetrySink) {
    const previous = await settings.read(userId);
    const updated = await settings.update(userId, patch);
    if (previous.telemetryEnabled !== updated.telemetryEnabled) {
      rawTelemetrySink.capture({
        distinctId: userId,
        event: "settings_telemetry_toggled",
        properties: { enabled: updated.telemetryEnabled },
      });
    }
    return updated;
  }
  return settings.update(userId, patch);
}
