import type { AiProviderId } from "@meridian/contracts/providers";

const PROVIDER_DISPLAY_NAMES: Record<AiProviderId, string> = {
  anthropic: "Anthropic",
  openrouter: "OpenRouter",
  openai: "OpenAI",
  google: "Google Gemini",
};

export function providerDisplayName(provider: AiProviderId): string {
  return PROVIDER_DISPLAY_NAMES[provider];
}
