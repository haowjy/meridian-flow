import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { ProjectId, UserId } from "@meridian/contracts";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { ThreadWorkBinding } from "@meridian/contracts/threads";

export interface FlowMcpScope {
  userId: UserId;
  projectId: ProjectId;
  threadId: ThreadId;
  turnId: TurnId;
  /**
   * Hosted Claude: the first turn of the running Claude session on this branch. What tool
   * results showed before it reached the model only as receipts. Optional because tokens minted
   * before deploy lack it; missing falls back to the current turn (may re-show a file once).
   */
  sessionStartTurnId?: TurnId;
  workBinding?: ThreadWorkBinding;
}

export interface FlowMcpTokens {
  mint(scope: FlowMcpScope, ttlMs: number): string;
  verify(token: string): FlowMcpScope | null;
}

const PREFIX = "fmcp1";

// The MCP connection key also encrypts stored OAuth tokens; derive a separate signing key so one key never serves two purposes
export function createFlowMcpTokens(sealingKey: Buffer, now = Date.now): FlowMcpTokens {
  const key = Buffer.from(hkdfSync("sha256", sealingKey, "", "flow-mcp-bearer-v1", 32));
  const sign = (payload: string) => createHmac("sha256", key).update(payload).digest();

  return {
    mint(scope, ttlMs) {
      const claims = { ...scope, exp: Math.floor((now() + ttlMs) / 1000) };
      const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
      return `${PREFIX}.${payload}.${sign(payload).toString("base64url")}`;
    },
    verify(token) {
      const [prefix, payload, signature, ...rest] = token.split(".");
      if (prefix !== PREFIX || !payload || !signature || rest.length) return null;
      const given = Buffer.from(signature, "base64url");
      const expected = sign(payload);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      // Only this server signs with this key, so a signed payload has the shape mint wrote
      const { exp, ...scope } = JSON.parse(
        Buffer.from(payload, "base64url").toString(),
      ) as FlowMcpScope & { exp: number };
      return exp * 1000 > now() ? scope : null;
    },
  };
}
