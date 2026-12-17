import { parseTokenKey } from "../domains/mcp/index.js";

export const DEV_SECRETS_SEALING_KEY = Buffer.alloc(
  32,
  "meridian-dev-secrets-sealing-key",
).toString("base64");

export function resolveSecretsSealingKey(environment: NodeJS.ProcessEnv): Buffer {
  const raw = environment.SECRETS_SEALING_KEY?.trim();
  if (raw) return parseTokenKey(raw);
  if (environment.NODE_ENV === "production")
    throw new Error("SECRETS_SEALING_KEY is required in production");
  return parseTokenKey(DEV_SECRETS_SEALING_KEY);
}
