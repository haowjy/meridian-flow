import {
  type ObjectStoreProvider,
  resolveObjectStoreProvider,
} from "@meridian/contracts/object-store-env";
import { DEV_SECRETS_SEALING_KEY } from "./secrets-sealing-key.js";

const DEFAULT_DEV_SECRETS = new Set([
  "",
  "dev-workos-key",
  "dev-workos-client",
  "dev-object-store-secret",
  DEV_SECRETS_SEALING_KEY,
]);
const WORKOS_TEST_API_KEY_PATTERN = /^sk_test_/i;

const PLACEHOLDER_SECRET_PATTERNS: Partial<Record<keyof ApiStartupEnv, RegExp[]>> = {
  WORKOS_CLIENT_ID: [/^client_\.\.\.$/i, /^client_ci/i],
};

export type ApiStartupEnv = {
  NODE_ENV: "development" | "test" | "production";
  APP_ENV: "dev" | "staging" | "production";
  DATABASE_URL?: string;
  objectStoreProvider: ObjectStoreProvider;
  S3_ACCESS_KEY?: string;
  S3_SECRET_KEY?: string;
  OBJECT_STORE_SIGNING_SECRET?: string;
  LOCAL_OBJECT_STORE_DIR?: string;
  WORKOS_API_KEY: string;
  WORKOS_CLIENT_ID: string;
  WORKOS_COOKIE_PASSWORD?: string;
  SECRETS_SEALING_KEY?: string;
  FLOW_GITHUB_TOKEN?: string;
};

function hasValue(value: string | undefined | null): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isRealSecret(
  key: keyof ApiStartupEnv,
  value: string | undefined | null,
  options: { allowWorkosTestApiKey?: boolean } = {},
): boolean {
  if (!hasValue(value)) return false;
  const trimmed = value.trim();
  if (DEFAULT_DEV_SECRETS.has(trimmed)) return false;
  if (
    key === "WORKOS_API_KEY" &&
    !options.allowWorkosTestApiKey &&
    WORKOS_TEST_API_KEY_PATTERN.test(trimmed)
  ) {
    return false;
  }
  return !(PLACEHOLDER_SECRET_PATTERNS[key] ?? []).some((pattern) => pattern.test(trimmed));
}

function requireValue(
  errors: string[],
  key: string,
  value: string | undefined,
  reason: string,
): void {
  if (!hasValue(value)) errors.push(`${key}: ${reason}`);
}

function requireRealSecret(
  errors: string[],
  key: keyof ApiStartupEnv,
  value: string | undefined,
  reason: string,
  options?: { allowWorkosTestApiKey?: boolean },
): void {
  if (!isRealSecret(key, value, options)) errors.push(`${key}: ${reason}`);
}

export function evaluateApiStartupGuards(config: ApiStartupEnv): { errors: string[] } {
  const errors: string[] = [];
  const isProduction = config.NODE_ENV === "production";
  const allowWorkosTestApiKey = config.APP_ENV === "staging";

  requireValue(errors, "DATABASE_URL", config.DATABASE_URL, "required for persistence.");

  if (config.objectStoreProvider === "s3") {
    requireValue(
      errors,
      "S3_ACCESS_KEY",
      config.S3_ACCESS_KEY,
      "required when S3 object storage is configured.",
    );
    requireValue(
      errors,
      "S3_SECRET_KEY",
      config.S3_SECRET_KEY,
      "required when S3 object storage is configured.",
    );
  }

  if (isProduction) {
    if (config.objectStoreProvider === "local")
      requireRealSecret(
        errors,
        "OBJECT_STORE_SIGNING_SECRET",
        config.OBJECT_STORE_SIGNING_SECRET,
        "must be set to a private secret in production with local object storage.",
      );
    if (config.objectStoreProvider === "local")
      requireValue(
        errors,
        "LOCAL_OBJECT_STORE_DIR",
        config.LOCAL_OBJECT_STORE_DIR,
        "must name a persistent directory in production with local object storage.",
      );
    requireRealSecret(
      errors,
      "WORKOS_API_KEY",
      config.WORKOS_API_KEY,
      "must be set to a real WorkOS API key in production.",
      { allowWorkosTestApiKey },
    );
    requireRealSecret(
      errors,
      "WORKOS_CLIENT_ID",
      config.WORKOS_CLIENT_ID,
      "must be set to a real WorkOS client id in production.",
    );
    requireRealSecret(
      errors,
      "SECRETS_SEALING_KEY",
      config.SECRETS_SEALING_KEY,
      "must be set to 32 random bytes, base64 encoded (openssl rand -base64 32), in production.",
    );
    requireValue(
      errors,
      "WORKOS_COOKIE_PASSWORD",
      config.WORKOS_COOKIE_PASSWORD,
      "required for sealed session cookies in production.",
    );
    requireValue(
      errors,
      "FLOW_GITHUB_TOKEN",
      config.FLOW_GITHUB_TOKEN,
      "required in production: shared egress IPs can exhaust GitHub's unauthenticated limit, which package imports and the curated sync rely on.",
    );
  }

  return { errors };
}

export async function assertApiStartupGuards(): Promise<void> {
  const { env } = await import("./env.js");

  const { errors } = evaluateApiStartupGuards({
    NODE_ENV: env.NODE_ENV,
    APP_ENV: env.APP_ENV,
    DATABASE_URL: env.DATABASE_URL,
    objectStoreProvider: resolveObjectStoreProvider(process.env),
    S3_ACCESS_KEY: process.env.S3_ACCESS_KEY,
    S3_SECRET_KEY: process.env.S3_SECRET_KEY,
    OBJECT_STORE_SIGNING_SECRET: process.env.OBJECT_STORE_SIGNING_SECRET,
    LOCAL_OBJECT_STORE_DIR: process.env.LOCAL_OBJECT_STORE_DIR,
    WORKOS_API_KEY: env.WORKOS_API_KEY,
    WORKOS_CLIENT_ID: env.WORKOS_CLIENT_ID,
    WORKOS_COOKIE_PASSWORD: env.WORKOS_COOKIE_PASSWORD,
    SECRETS_SEALING_KEY: process.env.SECRETS_SEALING_KEY,
    FLOW_GITHUB_TOKEN: process.env.FLOW_GITHUB_TOKEN,
  });
  if (errors.length > 0) {
    const details = errors.map((error) => `  - ${error}`).join("\n");
    throw new Error(`Invalid API startup configuration:\n${details}`);
  }
}
