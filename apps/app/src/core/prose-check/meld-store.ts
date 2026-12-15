import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { nativeLocks } from "../cross-context-locks";
import {
  cacheKeyUrl,
  MELD_CACHE_NAME,
  MELD_CACHE_PREFIX,
  MELD_LOCK_NAME,
  MELD_MODEL_SPEC,
  MELD_STAGING_CACHE_NAME,
  resolveModelBaseUrl,
} from "./model-spec";
import { clearScoreCache } from "./score-cache";

const ENABLED_STORAGE_KEY = "flow:meld-enabled";
/**
 * Written by install commit, Remove and On/Off so other tabs re-derive their
 * state from the Cache API and `flow:meld-enabled` (a `storage` event only
 * fires in the tabs that did not write).
 */
export const DEVICE_CHANGE_STORAGE_KEY = "flow:meld-device-change";

export type DownloadErrorKind = "storage" | "network" | "verify";

export type DownloadOutcome =
  | { ok: true }
  | { ok: false; cancelled: true }
  | { ok: false; cancelled: false; error: DownloadErrorKind };

export function readMeldEnabled(): boolean {
  if (typeof localStorage === "undefined") return true;
  try {
    const raw = localStorage.getItem(ENABLED_STORAGE_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

export function writeMeldEnabled(on: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(ENABLED_STORAGE_KEY, on ? "true" : "false");
  } catch {
    // Ignore storage write errors in restricted contexts.
  }
  announceDeviceChange();
}

export function announceDeviceChange(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(DEVICE_CHANGE_STORAGE_KEY, `${Date.now()}:${Math.random()}`);
  } catch {
    // Other tabs still re-derive when they become visible.
  }
}

/**
 * Cache API is the single source of truth for whether the model is installed:
 * all 4 files must be present with matching expected sizes.
 */
export async function isModelInstalled(): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  try {
    const exists = await caches.has(MELD_CACHE_NAME);
    if (!exists) return false;
    const cache = await caches.open(MELD_CACHE_NAME);
    for (const file of MELD_MODEL_SPEC.files) {
      const res = await cache.match(cacheKeyUrl(file.name));
      if (!res) return false;
      const sizeHeader = res.headers.get("X-Meld-Size") ?? res.headers.get("Content-Length");
      if (sizeHeader !== null && Number(sizeHeader) !== file.sizeBytes) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export async function checkFreeStorageQuota(
  minFreeBytes = MELD_MODEL_SPEC.minFreeQuotaBytes,
): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) return true;
  try {
    const estimate = await navigator.storage.estimate();
    if (
      typeof estimate.quota === "number" &&
      typeof estimate.usage === "number" &&
      Number.isFinite(estimate.quota) &&
      Number.isFinite(estimate.usage)
    ) {
      return estimate.quota - estimate.usage >= minFreeBytes;
    }
  } catch {
    // If estimate fails, fall through and let Cache API enforce actual quota.
  }
  return true;
}

async function deleteUnpublished(): Promise<void> {
  await Promise.all([
    caches.delete(MELD_CACHE_NAME).catch(() => {}),
    caches.delete(MELD_STAGING_CACHE_NAME).catch(() => {}),
  ]);
}

async function deleteOldModelCaches(keepName?: string): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((name) => name.startsWith(MELD_CACHE_PREFIX) && name !== keepName)
        .map((name) => caches.delete(name)),
    );
  } catch {
    // Best-effort cleanup.
  }
}

export async function downloadAndInstallModel(options: {
  signal: AbortSignal;
  onProgress: (receivedBytes: number, totalBytes: number) => void;
  baseUrl?: string;
  checkQuota?: () => Promise<boolean>;
}): Promise<DownloadOutcome> {
  const run = async (): Promise<DownloadOutcome> => {
    if (options.signal.aborted) return { ok: false, cancelled: true };
    // Another tab may have installed while this one waited on the lock.
    if (await isModelInstalled()) return { ok: true };

    const hasQuota = await (options.checkQuota ?? checkFreeStorageQuota)();
    if (!hasQuota) {
      return { ok: false, cancelled: false, error: "storage" };
    }

    const baseUrl = options.baseUrl ?? resolveModelBaseUrl();
    const totalBytes = MELD_MODEL_SPEC.totalBytes;
    let receivedBytes = 0;
    let lastProgressAt = 0;

    await caches.delete(MELD_STAGING_CACHE_NAME).catch(() => {});
    const stagingCache = await caches.open(MELD_STAGING_CACHE_NAME);

    try {
      for (const file of MELD_MODEL_SPEC.files) {
        if (options.signal.aborted) {
          await caches.delete(MELD_STAGING_CACHE_NAME).catch(() => {});
          return { ok: false, cancelled: true };
        }

        let response: Response;
        try {
          response = await fetch(`${baseUrl}${file.name}`, {
            signal: options.signal,
            mode: "cors",
          });
        } catch (err) {
          await caches.delete(MELD_STAGING_CACHE_NAME).catch(() => {});
          if (
            options.signal.aborted ||
            (err instanceof DOMException && err.name === "AbortError")
          ) {
            return { ok: false, cancelled: true };
          }
          return { ok: false, cancelled: false, error: "network" };
        }

        if (!response.ok || !response.body) {
          await caches.delete(MELD_STAGING_CACHE_NAME).catch(() => {});
          return { ok: false, cancelled: false, error: "network" };
        }

        const hasher = sha256.create();
        let fileBytes = 0;
        const transform = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            if (options.signal.aborted) {
              controller.error(new DOMException("Aborted", "AbortError"));
              return;
            }
            hasher.update(chunk);
            fileBytes += chunk.byteLength;
            receivedBytes += chunk.byteLength;
            const now = performance.now();
            if (now - lastProgressAt >= 60 || receivedBytes >= totalBytes) {
              lastProgressAt = now;
              options.onProgress(Math.min(receivedBytes, totalBytes), totalBytes);
            }
            controller.enqueue(chunk);
          },
        });

        const piped = response.body.pipeThrough(transform, { signal: options.signal });
        const headers = new Headers({
          "Content-Type": file.contentType,
          "Content-Length": String(file.sizeBytes),
          "X-Meld-Size": String(file.sizeBytes),
        });

        try {
          await stagingCache.put(
            cacheKeyUrl(file.name),
            new Response(piped, { status: 200, headers }),
          );
        } catch (err) {
          await caches.delete(MELD_STAGING_CACHE_NAME).catch(() => {});
          if (
            options.signal.aborted ||
            (err instanceof DOMException && err.name === "AbortError")
          ) {
            return { ok: false, cancelled: true };
          }
          if (err instanceof DOMException && err.name === "QuotaExceededError") {
            return { ok: false, cancelled: false, error: "storage" };
          }
          return { ok: false, cancelled: false, error: "network" };
        }

        const digest = bytesToHex(hasher.digest());
        if (fileBytes !== file.sizeBytes || digest !== file.sha256) {
          await caches.delete(MELD_STAGING_CACHE_NAME).catch(() => {});
          return { ok: false, cancelled: false, error: "verify" };
        }
      }

      if (options.signal.aborted) {
        await caches.delete(MELD_STAGING_CACHE_NAME).catch(() => {});
        return { ok: false, cancelled: true };
      }

      // The last of the four puts publishes the install (`isModelInstalled` needs all
      // four). Every exit before it deletes the final cache, so Cancel or an error
      // never leaves a partial or unannounced install behind.
      const finalCache = await caches.open(MELD_CACHE_NAME);
      for (const file of MELD_MODEL_SPEC.files) {
        const key = cacheKeyUrl(file.name);
        const staged = await stagingCache.match(key);
        if (options.signal.aborted) {
          await deleteUnpublished();
          return { ok: false, cancelled: true };
        }
        if (!staged) {
          await deleteUnpublished();
          return { ok: false, cancelled: false, error: "verify" };
        }
        await finalCache.put(key, staged);
      }

      await deleteOldModelCaches(MELD_CACHE_NAME);
      options.onProgress(totalBytes, totalBytes);
      announceDeviceChange();
      void navigator.storage?.persist?.().catch(() => {});
      return { ok: true };
    } catch (err) {
      await deleteUnpublished();
      if (options.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        return { ok: false, cancelled: true };
      }
      if (err instanceof DOMException && err.name === "QuotaExceededError") {
        return { ok: false, cancelled: false, error: "storage" };
      }
      return { ok: false, cancelled: false, error: "network" };
    }
  };

  const locks = nativeLocks();
  if (!locks) return run();

  try {
    return await locks.request(MELD_LOCK_NAME, { mode: "exclusive", signal: options.signal }, () =>
      run(),
    );
  } catch (err) {
    if (options.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      return { ok: false, cancelled: true };
    }
    return { ok: false, cancelled: false, error: "network" };
  }
}

export async function removeInstalledModel(): Promise<void> {
  await Promise.all([deleteOldModelCaches(), clearScoreCache()]);
  announceDeviceChange();
}
