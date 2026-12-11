import { z } from "zod";

export type ProviderCredentialId = string;

export const AI_PROVIDERS = ["anthropic"] as const;
export type AiProviderId = (typeof AI_PROVIDERS)[number];

export const PROVIDER_CREDENTIAL_KINDS = ["api_key"] as const;
export type ProviderCredentialKind = (typeof PROVIDER_CREDENTIAL_KINDS)[number];

export const PROVIDER_CREDENTIAL_STATUSES = ["unchecked", "accepted", "invalid", "error"] as const;
export type ProviderCredentialStatus = (typeof PROVIDER_CREDENTIAL_STATUSES)[number];

export const PROVIDER_ROUTES = ["flow", "api_key"] as const;
export type ProviderRoute = (typeof PROVIDER_ROUTES)[number];

export interface ProviderCredentialMetadata {
  email?: string;
  subscriptionType?: string;
  loginExpiresAt?: string;
}

export interface ProviderApiKeyView {
  id: ProviderCredentialId;
  keyHint: string;
  status: ProviderCredentialStatus;
  statusReason: string | null;
  checkedAt: string | null;
  updatedAt: string;
}

export interface ProviderAccountView {
  provider: AiProviderId;
  route: ProviderRoute;
  apiKey: ProviderApiKeyView | null;
}

export interface ProvidersListResponse {
  providers: ProviderAccountView[];
}

export interface ProviderAccountResponse {
  provider: ProviderAccountView;
}

export interface RemoveProviderApiKeyResponse {
  provider: ProviderAccountView;
  undoToken: string | null;
}

export const aiProviderIdSchema = z.enum(AI_PROVIDERS);

export const MAX_PROVIDER_API_KEY_LENGTH = 512;

export const putProviderApiKeySchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(1, "API key is required")
    .max(MAX_PROVIDER_API_KEY_LENGTH, "API key is too long"),
});

export type PutProviderApiKeyRequest = z.infer<typeof putProviderApiKeySchema>;

export const restoreProviderApiKeySchema = z.object({
  undoToken: z.string().min(1, "Undo token is required"),
});

export type RestoreProviderApiKeyRequest = z.infer<typeof restoreProviderApiKeySchema>;

export const putProviderRoutingSchema = z.object({
  route: z.enum(PROVIDER_ROUTES),
});

export type PutProviderRoutingRequest = z.infer<typeof putProviderRoutingSchema>;
