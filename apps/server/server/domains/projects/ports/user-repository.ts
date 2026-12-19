import type { UserId } from "@meridian/contracts/runtime";

export interface EnsureUserInput {
  externalId: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

export class AccountLinkConflictError extends Error {
  readonly name = "AccountLinkConflictError";

  constructor() {
    super("Email is already associated with a different authentication identity");
  }
}

export interface ProvisionedUser {
  id: UserId;
  writingPackGivenAt: string | null;
  onboardedAt: string | null;
  created: boolean;
}

export interface UserRepository {
  ensureUser(input: EnsureUserInput): Promise<ProvisionedUser>;
  findByExternalId(externalId: string): Promise<{ id: UserId } | null>;
  findOnboardedAt(userId: UserId): Promise<string | null>;
  markOnboarded(userId: UserId, at?: string): Promise<string>;
  clearOnboarded(identifier: string): Promise<{ userId: UserId; email: string } | null>;
}
