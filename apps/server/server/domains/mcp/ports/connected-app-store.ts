import type { UserId } from "@meridian/contracts";
import type { ConnectedAppId } from "@meridian/contracts/mcp";

export const DEFAULT_MCP_CLIENT_LABEL = "Connected app";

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
  /** Specific client label when known on this request; null preserves any existing label. */
  clientLabel: string | null;
  grantSid: string | null;
}

export type VerifyConnectedAppAccessResult =
  | { allowed: true; id: ConnectedAppId; clientLabel: string }
  | { allowed: false };

export interface ConnectedAppStore {
  listActive(userId: UserId): Promise<ConnectedAppRecord[]>;
  verifyAndRecordAccess(
    input: VerifyConnectedAppAccessInput,
  ): Promise<VerifyConnectedAppAccessResult>;
  revoke(userId: UserId, id: ConnectedAppId): Promise<boolean>;
  /** Whether this grant still holds: the app isn't disconnected and the grant's sid wasn't revoked. */
  isGrantActive(id: ConnectedAppId, grantSid: string | null): Promise<boolean>;
}
