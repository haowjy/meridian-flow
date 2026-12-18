import {
  API_DEBUG_ONBOARDING_RESET_PATH,
  type ResetOnboardingResponse,
  resetOnboardingResponseSchema,
} from "@meridian/contracts/protocol";
import { CliError } from "../../core/cli-error";
import type { CommandSpec } from "../../core/command";
import { jsonResponse } from "../../core/session";

function renderReset(result: ResetOnboardingResponse): string {
  return `Cleared onboarded_at for ${result.email} (${result.userId})`;
}

export const onboardingResetCommand: CommandSpec = {
  path: ["onboarding", "reset"],
  args: "[user]",
  summary: "Clear onboarded_at for a user (id, email, externalId, or current user)",
  route: `POST ${API_DEBUG_ONBOARDING_RESET_PATH}`,
  options: {},
  examples: [
    "./mf onboarding reset",
    "./mf onboarding reset dev@meridian.local",
    "./mf onboarding reset <userId>",
  ],
  async run(ctx) {
    if (ctx.positionals.length > 1) {
      throw new CliError("usage", "Expected at most one [user] argument");
    }
    const target = ctx.positionals[0]?.trim();
    const session = await ctx.session();
    const result = await session.request(
      "POST",
      API_DEBUG_ONBOARDING_RESET_PATH,
      target ? { user: target } : {},
      { decode: jsonResponse(resetOnboardingResponseSchema) },
    );
    ctx.out.result(result as ResetOnboardingResponse, renderReset);
    return undefined;
  },
};
