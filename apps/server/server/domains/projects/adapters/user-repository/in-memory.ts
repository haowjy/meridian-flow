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
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      };
      rowsByExternalId.set(input.externalId, row);
      return { id: row.id, writingPackGivenAt: null, created: !existing };
    },
  };
}
