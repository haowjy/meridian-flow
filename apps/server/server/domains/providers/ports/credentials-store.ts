import type { UserId } from "@meridian/contracts";
import type {
  AiProviderId,
  ProviderCredentialId,
  ProviderCredentialKind,
  ProviderCredentialMetadata,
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
  metadata: ProviderCredentialMetadata | null;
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

  deleteApiKeyAtomic(
    userId: UserId,
    provider: AiProviderId,
  ): Promise<{
    route: ProviderRoute;
    removed: {
      credential: StoredProviderCredential;
      previousRoute: ProviderRoute;
    } | null;
  }>;

  restoreApiKeyAtomic(input: {
    userId: UserId;
    provider: AiProviderId;
    ciphertext: string;
    keyHint: string;
    status: ProviderCredentialStatus;
    statusReason: string | null;
    checkedAt: Date | null;
    route: ProviderRoute;
  }): Promise<
    | { ok: true; credential: StoredProviderCredential; route: ProviderRoute }
    | { ok: false; reason: "already_exists" }
  >;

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
