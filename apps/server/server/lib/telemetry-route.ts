import type { UserId } from "@meridian/contracts/runtime";
import { telemetryBatchSchema } from "@meridian/contracts/telemetry";
import { createError } from "nitro/h3";
import type { AccountSettingsRepository } from "../domains/preferences/index.js";
import type { TelemetryPropertyValue, TelemetrySink } from "../domains/telemetry/index.js";

function definedProperties(
  raw: Record<string, TelemetryPropertyValue | undefined>,
): Record<string, TelemetryPropertyValue> {
  const properties: Record<string, TelemetryPropertyValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined) properties[key] = value;
  }
  return properties;
}

export async function ingestClientTelemetry(
  deps: {
    accountSettings: Pick<AccountSettingsRepository, "read">;
    rawTelemetrySink: TelemetrySink;
  },
  userId: UserId,
  body: unknown,
): Promise<void> {
  const parsed = telemetryBatchSchema.safeParse(body);
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid telemetry batch" });
  if (parsed.data.accountId !== userId)
    throw createError({ statusCode: 400, message: "Account mismatch" });

  const settings = await deps.accountSettings.read(userId);
  if (settings.telemetryEnabled === false) return;

  for (const item of parsed.data.events) {
    deps.rawTelemetrySink.capture({
      distinctId: userId,
      event: item.event,
      properties: definedProperties(item.properties),
    });
  }
}
