export type ObjectStoreProvider = "local" | "s3";

type Env = Readonly<Record<string, string | undefined>>;

export type ObjectStoreConfig =
  | { provider: "local" }
  | {
      provider: "s3";
      bucket: string;
      region: string;
      endpoint: string | undefined;
    };

export function resolveObjectStoreProvider(env: Env): ObjectStoreProvider {
  return env.S3_ENDPOINT?.trim() || env.S3_BUCKET?.trim() ? "s3" : "local";
}

export function objectStoreConfig(env: Env): ObjectStoreConfig {
  const provider = resolveObjectStoreProvider(env);
  if (provider === "local") return { provider };
  return {
    provider: "s3",
    bucket: env.S3_BUCKET?.trim() || "meridian-dev",
    region: env.S3_REGION?.trim() || "auto",
    endpoint: env.S3_ENDPOINT?.trim() || undefined,
  };
}

export function objectStoreReadOrigins(config: ObjectStoreConfig): string[] {
  if (config.provider !== "s3") return [];
  const origin = new URL(config.endpoint || `https://s3.${config.region}.amazonaws.com`);
  return [origin.origin];
}
