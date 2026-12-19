import { randomUUID } from "node:crypto";
import type { UserId } from "@meridian/contracts/runtime";
import {
  AccountLinkConflictError,
  type EnsureUserInput,
  type ProvisionedUser,
  type UserRepository,
} from "../../ports/user-repository.js";

type UserRow = EnsureUserInput & {
  id: UserId;
  onboardedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export function createInMemoryUserRepository(): UserRepository {
  const rowsByExternalId = new Map<string, UserRow>();

  function now(): string {
    return new Date().toISOString();
  }

  return {
    async findByExternalId(externalId: string): Promise<{ id: UserId } | null> {
      const existing = rowsByExternalId.get(externalId);
      return existing ? { id: existing.id } : null;
    },
    async findOnboardedAt(userId: UserId): Promise<string | null> {
      const row = [...rowsByExternalId.values()].find((candidate) => candidate.id === userId);
      return row?.onboardedAt ?? null;
    },
    async markOnboarded(userId: UserId, at = now()): Promise<string> {
      const row = [...rowsByExternalId.values()].find((candidate) => candidate.id === userId);
      if (!row) throw new Error(`User ${userId} not found while marking onboarded`);
      row.onboardedAt ??= at;
      row.updatedAt = at;
      return row.onboardedAt;
    },
    async clearOnboarded(identifier: string): Promise<{ userId: UserId; email: string } | null> {
      const trimmed = identifier.trim();
      if (!trimmed) return null;
      const row = [...rowsByExternalId.values()].find(
        (candidate) =>
          candidate.id === trimmed ||
          candidate.email === trimmed ||
          candidate.externalId === trimmed,
      );
      if (!row) return null;
      row.onboardedAt = null;
      row.updatedAt = now();
      return { userId: row.id, email: row.email };
    },
    async ensureUser(input: EnsureUserInput): Promise<ProvisionedUser> {
      const existing = rowsByExternalId.get(input.externalId);
      const emailOwner = [...rowsByExternalId.values()].find((row) => row.email === input.email);
      if (emailOwner && emailOwner.externalId !== input.externalId) {
        throw new AccountLinkConflictError();
      }
      const timestamp = now();
      const row = {
        ...input,
        id: existing?.id ?? (randomUUID() as UserId),
        onboardedAt: existing?.onboardedAt ?? null,
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      };
      rowsByExternalId.set(input.externalId, row);
      return {
        id: row.id,
        writingPackGivenAt: null,
        onboardedAt: row.onboardedAt,
        created: !existing,
      };
    },
  };
}
