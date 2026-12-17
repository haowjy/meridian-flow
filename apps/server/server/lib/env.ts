import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";
import { isProductionEnv } from "./production-env.js";

export const env = createEnv({
  server: {
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_ENV: z.enum(["dev", "staging", "production"]).default("dev"),
    APP_DEBUG: z.enum(["0", "1", "true", "false"]).optional(),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.string().min(1).optional(),

    WORKOS_API_KEY: z.string().default("dev-workos-key"),
    WORKOS_CLIENT_ID: z.string().default("dev-workos-client"),
    WORKOS_COOKIE_PASSWORD: z.string().default(""),
    WORKOS_REDIRECT_URI: z.string().url().optional(),
    WORKOS_AUTHKIT_DOMAIN: z.string().min(1).optional(),
    FLOW_MARKETPLACE_ADMIN_TOKEN: z.string().min(1).optional(),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});

export function resolveDebugPathsEnabled(input: {
  rawNodeEnv?: string;
  rawAppEnv?: string;
  debugFlag?: string;
}): boolean {
  if (isProductionEnv(input)) return false;
  return input.debugFlag === "1" || input.debugFlag === "true";
}

export const debugPathsEnabled = resolveDebugPathsEnabled({
  rawNodeEnv: process.env.NODE_ENV,
  rawAppEnv: process.env.APP_ENV,
  debugFlag: process.env.APP_DEBUG,
});

export function resolveWakeSweepIntervalMs(raw: string | undefined): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30_000;
}

export function resolveObsVerbose(input: {
  rawNodeEnv?: string;
  obsVerbose?: string;
}): ReadonlySet<string> {
  if (input.rawNodeEnv !== "development" && input.rawNodeEnv !== "test") return new Set();

  const knownCategories = new Set(["gateway.chunks"]);
  return new Set(
    input.obsVerbose
      ?.split(",")
      .map((category) => category.trim())
      .filter((category) => knownCategories.has(category)) ?? [],
  );
}
