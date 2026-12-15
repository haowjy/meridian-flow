import { t } from "@lingui/core/macro";
import type { AiProviderId } from "@meridian/contracts/providers";

export function providerName(provider: AiProviderId): string {
  switch (provider) {
    case "anthropic":
      return t`Anthropic`;
    case "openrouter":
      return t`OpenRouter`;
    case "openai":
      return t`OpenAI`;
    case "google":
      return t`Google Gemini`;
  }
}

export const PROVIDER_BILLING_URLS: Record<AiProviderId, string> = {
  anthropic: "https://console.anthropic.com/settings/billing",
  openrouter: "https://openrouter.ai/settings/credits",
  openai: "https://platform.openai.com/settings/organization/billing/overview",
  google: "https://console.cloud.google.com/billing",
};
