import { createHmac } from "node:crypto";
import { type Database, secretsSealingKeyCheck } from "@meridian/database";
import { parseTokenKey } from "../domains/mcp/index.js";

// The old "mcp-token-key" seed stays: changing these bytes makes every local stored secret unreadable.
export const DEV_SECRETS_SEALING_KEY = Buffer.alloc(32, "meridian-dev-mcp-token-key").toString(
  "base64",
);

const KEY_CHECK_LABEL = "meridian-flow secrets sealing key check";

export function resolveSecretsSealingKey(environment: NodeJS.ProcessEnv): Buffer {
  const raw = environment.SECRETS_SEALING_KEY?.trim();
  if (raw) return parseTokenKey(raw);
  if (environment.NODE_ENV === "production")
    throw new Error("SECRETS_SEALING_KEY is required in production");
  return parseTokenKey(DEV_SECRETS_SEALING_KEY);
}

export function secretsSealingKeyCheckValue(key: Buffer): string {
  return createHmac("sha256", key).update(KEY_CHECK_LABEL).digest("base64url");
}

export async function readSecretsSealingKeyCheckValue(db: Database): Promise<string | null> {
  const [row] = await db
    .select({ checkValue: secretsSealingKeyCheck.checkValue })
    .from(secretsSealingKeyCheck);
  return row?.checkValue ?? null;
}

/** Stores the key's check value on a database's first boot; afterwards reports whether the running key is the one this database's secrets were sealed with. */
export async function claimSecretsSealingKey(
  db: Database,
  key: Buffer,
): Promise<"matched" | "mismatched"> {
  const checkValue = secretsSealingKeyCheckValue(key);
  // Two machines booting at once both insert; the loser's row is dropped and it compares against the winner's.
  await db.insert(secretsSealingKeyCheck).values({ checkValue }).onConflictDoNothing();
  return (await readSecretsSealingKeyCheckValue(db)) === checkValue ? "matched" : "mismatched";
}
