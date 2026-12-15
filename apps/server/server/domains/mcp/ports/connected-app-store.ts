import type { UserId } from "@meridian/contracts";
import type { ConnectedAppId } from "@meridian/contracts/mcp";

export interface ConnectedAppRecord {
  id: ConnectedAppId;
  userId: UserId;
  clientId: string;
  clientLabel: string;
  connectedAt: Date;
  lastUsedAt: Date;
}

export interface VerifyConnectedAppAccessInput {
  userId: UserId;
  clientId: string;
  clientLabel: string;
  tokenIssuedAt: Date | null;
}

export interface ConnectedAppStore {
  listActive(userId: UserId): Promise<ConnectedAppRecord[]>;
  verifyAndRecordAccess(input: VerifyConnectedAppAccessInput): Promise<{ allowed: boolean }>;
  revoke(userId: UserId, id: ConnectedAppId): Promise<boolean>;
}
