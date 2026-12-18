export type ObjectStoreProvider = "local" | "s3";

type Env = Readonly<Record<string, string | undefined>>;

export type ObjectStoreConfig =
  | { provider: "local" }
  | { provider: "s3"; bucket: string; region: string; endpoint: string };

// S3_ENDPOINT alone selects S3: the app service gets only that variable for its
// img-src policy, so the server must not choose S3 from anything the app lacks.
export function resolveObjectStoreProvider(env: Env): ObjectStoreProvider {
  return env.S3_ENDPOINT?.trim() ? "s3" : "local";
}

export function objectStoreConfig(env: Env): ObjectStoreConfig {
  const endpoint = env.S3_ENDPOINT?.trim();
  if (!endpoint) return { provider: "local" };
  return {
    provider: "s3",
    bucket: env.S3_BUCKET?.trim() || "meridian-dev",
    region: env.S3_REGION?.trim() || "auto",
    endpoint,
  };
}

export function objectStoreReadOrigins(config: ObjectStoreConfig): string[] {
  return config.provider === "s3" ? [new URL(config.endpoint).origin] : [];
}
