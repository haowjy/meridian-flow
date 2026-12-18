import { tmpdir } from "node:os";
import path from "node:path";
import { objectStoreConfig } from "@meridian/contracts/object-store-env";
import {
  LocalObjectStoreAdapter,
  type ObjectStorePort,
  S3ObjectStoreAdapter,
} from "../domains/storage/index.js";

const SIGNED_URL_TTL_SECONDS = 900;

export function createObjectStoreFromEnv(): {
  objectStore: ObjectStorePort;
  localObjectStore: LocalObjectStoreAdapter | null;
} {
  const config = objectStoreConfig(process.env);
  if (config.provider === "local") {
    const localObjectStore = new LocalObjectStoreAdapter({
      rootDir: process.env.LOCAL_OBJECT_STORE_DIR ?? path.join(tmpdir(), "meridian-object-store"),
      signedUrlBasePath: "/api/object-store/local",
      signingSecret: process.env.OBJECT_STORE_SIGNING_SECRET ?? "dev-object-store-secret",
      signedUrlTtlSeconds: SIGNED_URL_TTL_SECONDS,
    });
    return { objectStore: localObjectStore, localObjectStore };
  }
  const objectStore = new S3ObjectStoreAdapter({
    bucket: config.bucket,
    region: config.region,
    endpoint: config.endpoint,
    accessKeyId: process.env.S3_ACCESS_KEY,
    secretAccessKey: process.env.S3_SECRET_KEY,
    forcePathStyle: true,
    signedUrlTtlSeconds: SIGNED_URL_TTL_SECONDS,
  });
  return { objectStore, localObjectStore: null };
}
