import { z } from "zod";
import { reasoningLevelSchema } from "../agents/execution-knobs.js";

export const ACCOUNT_LANGUAGES = ["en", "zh"] as const;
export type AccountLanguage = (typeof ACCOUNT_LANGUAGES)[number];
export const ACCOUNT_THEMES = ["ink-jade", "dark"] as const;
export type AccountTheme = (typeof ACCOUNT_THEMES)[number];
const accountAppearanceSchema = z.strictObject({
  language: z.enum(ACCOUNT_LANGUAGES),
  theme: z.enum(ACCOUNT_THEMES),
  statsForNerds: z.boolean(),
  telemetryEnabled: z.boolean(),
});
export type AccountAppearancePreferences = z.infer<typeof accountAppearanceSchema>;
export const DEFAULT_ACCOUNT_APPEARANCE: AccountAppearancePreferences = {
  language: "en",
  theme: "ink-jade",
  statsForNerds: false,
  telemetryEnabled: true,
};

const preferenceId = z.string().min(1);
const favorites = z.array(preferenceId).transform((items) => [...new Set(items)]);

export const accountSettingsSchema = accountAppearanceSchema.extend({
  composerSetup: z
    .strictObject({
      perAgent: z
        .record(
          preferenceId,
          z.strictObject({
            model: preferenceId.nullable().optional(),
            effort: reasoningLevelSchema.nullable().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
  favoriteAgents: favorites.optional(),
  favoriteModels: favorites.optional(),
});
export type AccountSettings = z.infer<typeof accountSettingsSchema>;

export const accountSettingsPatchSchema = accountSettingsSchema
  .partial()
  .refine((patch) => Object.keys(patch).length > 0);
