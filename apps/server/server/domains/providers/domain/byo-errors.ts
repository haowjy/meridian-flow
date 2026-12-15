import type { AiProviderId, ProviderCredentialStatus } from "@meridian/contracts/providers";

export interface ProviderErrorSummary {
  readonly status: number | null;
  readonly message: string;
}

export type ByoFailure = {
  readonly kind: "byo_auth_failed" | "byo_credits_exhausted" | "byo_limit_reached";
  readonly message: string;
  readonly providerError?: ProviderErrorSummary;
  readonly nextStatus?: {
    readonly status: Extract<ProviderCredentialStatus, "invalid" | "out_of_credit">;
    readonly reason: string;
  };
};

const PROVIDER_DISPLAY_NAMES: Record<AiProviderId, string> = {
  anthropic: "Anthropic",
  openrouter: "OpenRouter",
  openai: "OpenAI",
  google: "Google Gemini",
};

export function providerDisplayName(provider: AiProviderId): string {
  return PROVIDER_DISPLAY_NAMES[provider];
}

function isOutOfCreditError(
  provider: AiProviderId,
  event: { code: string; providerError?: { status?: number | null } },
  rawDetail: string,
): boolean {
  const status = event.providerError?.status ?? null;
  switch (provider) {
    case "anthropic":
      return event.code === "invalid_request" && /credit balance is too low/i.test(rawDetail);
    case "openrouter":
      return status === 402 || /insufficient credits|more credits|can only afford/i.test(rawDetail);
    case "openai":
      return /insufficient_quota|exceeded your current quota|billing hard limit/i.test(rawDetail);
    case "google":
      return /billing.*not enabled|RESOURCE_EXHAUSTED.*billing/i.test(rawDetail);
  }
}

export function classifyByoError(
  provider: AiProviderId,
  event: {
    code: string;
    message: string;
    providerError?: { status?: number | null; message?: string };
  },
): ByoFailure | null {
  const name = providerDisplayName(provider);
  const providerStatus = event.providerError?.status ?? null;
  if (event.code === "auth_error") {
    const reason = `${name} rejected this key.`;
    return {
      kind: "byo_auth_failed",
      message: `Your ${name} API key wasn't accepted.`,
      nextStatus: { status: "invalid", reason },
      ...(event.providerError
        ? { providerError: { status: providerStatus, message: reason } }
        : {}),
    };
  }
  const rawDetail = event.providerError?.message ?? event.message;
  if (isOutOfCreditError(provider, event, rawDetail)) {
    const reason = `Your ${name} account is out of credit.`;
    return {
      kind: "byo_credits_exhausted",
      message: reason,
      nextStatus: { status: "out_of_credit", reason },
      ...(event.providerError ? { providerError: { status: providerStatus, message: "" } } : {}),
    };
  }
  if (event.code === "rate_limited") {
    return {
      kind: "byo_limit_reached",
      message: `Your ${name} limit was reached.`,
      ...(event.providerError ? { providerError: { status: providerStatus, message: "" } } : {}),
    };
  }
  return null;
}

// Never persist raw provider diagnostic text from a credential-bearing request.
export function sanitizeByoError<
  T extends { message: string; providerError?: { status?: number | null; message: string } },
>(provider: AiProviderId, event: T): T {
  const name = providerDisplayName(provider);
  return {
    ...event,
    message: `${name} couldn't complete this request.`,
    ...(event.providerError
      ? { providerError: { status: event.providerError.status ?? null, message: "" } }
      : {}),
  };
}
