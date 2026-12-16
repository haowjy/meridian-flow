import { MAX_IMPORT_UPLOAD_BYTES } from "@meridian/contracts/agents";
import type { ObjectStorePort } from "../../storage/index.js";
import { IMPORT_MAINTENANCE } from "./maintenance-policy.js";

const prefix = "staged/agent-packages/";
const day = 24 * 60 * 60 * 1000;
const scope = (accountId: string, digest: string) => `${prefix}${accountId}/${digest}/`;
const expiresAt = (key: string) => Number(key.split("/").at(-1));

async function* listed(objects: ObjectStorePort, key: string) {
  let cursor: string | undefined;
  do {
    const page = await objects.list(key, { cursor, limit: IMPORT_MAINTENANCE.batch });
    if (!page.ok) throw new Error(page.error.message);
    for (const entry of page.value.keys) yield entry.key;
    cursor = page.value.cursor;
  } while (cursor);
}

export function createAgentUploadStaging(objects: ObjectStorePort) {
  return {
    async keep(accountId: string, digest: string, bytes: Buffer) {
      // A new day's upload gets a new key, so expiry cannot delete a refreshed upload.
      const expiry = Math.ceil((Date.now() + IMPORT_MAINTENANCE.expiryMs) / day) * day;
      const result = await objects.put(
        `${scope(accountId, digest)}${expiry}`,
        bytes,
        "application/zip",
      );
      if (!result.ok) throw new Error(result.error.message);
    },
    async read(accountId: string, digest: string) {
      for await (const key of listed(objects, scope(accountId, digest))) {
        if (expiresAt(key) <= Date.now()) continue;
        const result = await objects.get(key, { maxBytes: MAX_IMPORT_UPLOAD_BYTES });
        if (result.ok) return Buffer.from(result.value.bytes);
        if (result.error.code !== "not_found") throw new Error(result.error.message);
      }
    },
  };
}

export async function sweepAgentUploads(objects: ObjectStorePort) {
  const now = Date.now();
  const expired = [];
  // Finish listing before deleting: local object store cursors are offsets.
  for await (const key of listed(objects, prefix)) if (expiresAt(key) <= now) expired.push(key);
  for (const key of expired) {
    const result = await objects.delete(key);
    if (!result.ok) throw new Error(result.error.message);
  }
  return expired.length;
}
