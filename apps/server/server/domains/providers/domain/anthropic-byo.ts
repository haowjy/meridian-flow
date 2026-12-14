import type { ProviderCredentialStatus } from "@meridian/contracts/providers";

export interface ProviderErrorSummary {
  readonly status: number | null;
  readonly message: string;
}

export type AnthropicByoFailure = {
  readonly kind: "byo_auth_failed" | "byo_credits_exhausted" | "byo_limit_reached";
  readonly message: string;
  readonly providerError?: ProviderErrorSummary;
  readonly nextStatus?: {
    readonly status: Extract<ProviderCredentialStatus, "invalid" | "out_of_credit">;
    readonly reason: string;
  };
};

export function classifyAnthropicByoError(event: {
  code: string;
  message: string;
  providerError?: { status?: number | null; message?: string };
}): AnthropicByoFailure | null {
  const providerStatus = event.providerError?.status ?? null;
  if (event.code === "auth_error") {
    return {
      kind: "byo_auth_failed",
      message: "Your Anthropic API key wasn't accepted.",
      nextStatus: { status: "invalid", reason: "Anthropic rejected this key." },
      ...(event.providerError
        ? { providerError: { status: providerStatus, message: "Anthropic rejected this key." } }
        : {}),
    };
  }
  const rawDetail = event.providerError?.message ?? event.message;
  if (event.code === "invalid_request" && /credit balance is too low/i.test(rawDetail)) {
    return {
      kind: "byo_credits_exhausted",
      message: "Your Anthropic account is out of credit.",
      nextStatus: { status: "out_of_credit", reason: "Your Anthropic account is out of credit." },
      ...(event.providerError ? { providerError: { status: providerStatus, message: "" } } : {}),
    };
  }
  if (event.code === "rate_limited") {
    return {
      kind: "byo_limit_reached",
      message: "Your Anthropic limit was reached.",
      ...(event.providerError ? { providerError: { status: providerStatus, message: "" } } : {}),
    };
  }
  return null;
}

// Never persist raw provider diagnostic text from a credential-bearing request.
export function sanitizeAnthropicByoError<
  T extends { message: string; providerError?: { status?: number | null; message: string } },
>(event: T): T {
  return {
    ...event,
    message: "Anthropic couldn't complete this request.",
    ...(event.providerError
      ? { providerError: { status: event.providerError.status ?? null, message: "" } }
      : {}),
  };
}
