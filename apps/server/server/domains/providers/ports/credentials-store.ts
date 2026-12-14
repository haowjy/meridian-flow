import type { UserId } from "@meridian/contracts";
import type {
  AiProviderId,
  ProviderCredentialId,
  ProviderCredentialKind,
  ProviderCredentialStatus,
  ProviderRoute,
} from "@meridian/contracts/providers";

export interface StoredProviderCredential {
  id: ProviderCredentialId;
  userId: UserId;
  provider: AiProviderId;
  kind: ProviderCredentialKind;
  version: number;
  ciphertext: string | null;
  keyHint: string | null;
  status: ProviderCredentialStatus;
  statusReason: string | null;
  checkedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredProviderRouting {
  userId: UserId;
  provider: AiProviderId;
  route: ProviderRoute;
  updatedAt: Date;
}

export interface ProviderCredentialsStore {
  listForUser(userId: UserId): Promise<{
    credentials: StoredProviderCredential[];
    routings: StoredProviderRouting[];
  }>;

  findForProvider(
    userId: UserId,
    provider: AiProviderId,
  ): Promise<{
    credentials: StoredProviderCredential[];
    routing: StoredProviderRouting | null;
  }>;

  findActiveApiKey(
    userId: UserId,
    provider: AiProviderId,
  ): Promise<StoredProviderCredential | null>;

  findCredentialById(
    userId: UserId,
    provider: AiProviderId,
    kind: ProviderCredentialKind,
    credentialId: ProviderCredentialId,
  ): Promise<StoredProviderCredential | null>;

  saveApiKeyAtomic(input: {
    userId: UserId;
    provider: AiProviderId;
    ciphertext: string;
    keyHint: string;
  }): Promise<{
    credential: StoredProviderCredential;
    route: ProviderRoute;
  }>;

  deleteApiKeyAtomic(userId: UserId, provider: AiProviderId): Promise<{ route: ProviderRoute }>;

  setRoutingAtomic(
    userId: UserId,
    provider: AiProviderId,
    route: ProviderRoute,
  ): Promise<{ ok: true; route: ProviderRoute } | { ok: false; reason: "credential_missing" }>;

  updateStatusIfVersion(input: {
    userId: UserId;
    credentialId: ProviderCredentialId;
    version: number;
    status: ProviderCredentialStatus;
    statusReason: string | null;
    checkedAt: Date;
  }): Promise<boolean>;
}
