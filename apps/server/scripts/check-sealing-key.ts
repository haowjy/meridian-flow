import { createDb } from "@meridian/database";
import { parseTokenKey } from "../server/domains/mcp/index.js";
import {
  readSecretsSealingKeyCheckValue,
  secretsSealingKeyCheckValue,
} from "../server/lib/secrets-sealing-key.js";

// Reads only the two variables it is handed, never a .env file, so the key checked is the operator's saved copy.
async function main(): Promise<number> {
  const rawKey = process.env.SECRETS_SEALING_KEY?.trim();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!rawKey || !databaseUrl) {
    console.error(
      "Set SECRETS_SEALING_KEY to the saved key and DATABASE_URL to the database to check.",
    );
    return 2;
  }
  const expected = secretsSealingKeyCheckValue(parseTokenKey(rawKey));
  const db = createDb(databaseUrl);
  try {
    const stored = await readSecretsSealingKeyCheckValue(db);
    if (stored === null) {
      console.error("no check value: this database has not been started by a server with a key");
      return 1;
    }
    if (stored !== expected) {
      console.error("mismatch: this key did not seal this database's secrets");
      return 1;
    }
    console.log("match: this key opens this database's secrets");
    return 0;
  } finally {
    await db.close();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
