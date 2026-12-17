import { createSecretCipher } from "../../../shared/secret-cipher.js";

export interface TokenCipher {
  seal(token: string, owner: { connectionId: string; accountId: string }): string;
  open(sealed: string, owner: { connectionId: string; accountId: string }): string;
}

export function parseTokenKey(raw: string): Buffer {
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) throw new Error("SECRETS_SEALING_KEY must be 32 bytes, base64 encoded");
  return key;
}

export function createTokenCipher(key: Buffer): TokenCipher {
  const cipher = createSecretCipher(key);
  const aad = (owner: { connectionId: string; accountId: string }) =>
    `${owner.connectionId}:${owner.accountId}`;
  return {
    seal: (token, owner) => cipher.seal(token, aad(owner)),
    open: (sealed, owner) => cipher.open(sealed, aad(owner)),
  };
}
