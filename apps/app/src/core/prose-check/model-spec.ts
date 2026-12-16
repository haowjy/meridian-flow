type MeldModelFileSpec = {
  readonly name: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly contentType: string;
};

const MELD_FILES: readonly MeldModelFileSpec[] = [
  {
    name: "model.onnx",
    sizeBytes: 1_019_028,
    sha256: "ab4032f8c642cedff2fe1d633dd3f33067f28cec2cbd4096916f6903af719189",
    contentType: "application/octet-stream",
  },
  {
    name: "model.onnx_data",
    sizeBytes: 578_483_136,
    sha256: "15613d5f2ca370980aa7815f5f5e08c2d5aebc71d58eb2e0c0415d4bdd15ae13",
    contentType: "application/octet-stream",
  },
  {
    name: "tokenizer.json",
    sizeBytes: 3_583_228,
    sha256: "6c8aaa9a542084f2457eab775d4eeb51f92a70c0fd9de28d5edb0ddec3c08d30",
    contentType: "application/json",
  },
  {
    name: "tokenizer_config.json",
    sizeBytes: 380,
    sha256: "fb54f027372062b2ca52282efb04d178a8b57167a00cd8f4e816515823a2c016",
    contentType: "application/json",
  },
];

export const MELD_MODEL_SPEC = {
  modelVersion: "v2-q4f16-r1",
  /** Bump when hotspot extraction or scoring changes to invalidate cached scores without re-downloading weights. */
  scoringVersion: 1,
  baseUrl: "https://models.meridian-flow.com/meld/v2-q4f16-r1/",
  ortWasmBasePath: "/assets/ort-1.31.1/",
  files: MELD_FILES,
  totalBytes: MELD_FILES.reduce((sum, file) => sum + file.sizeBytes, 0),
  clsId: 50281,
  sepId: 50282,
  rho: 0.25,
  maxTokensGpu: 512,
  maxTokensCpu: 256,
  minProseWords: 40,
  minFreeQuotaBytes: 1_200_000_000,
} as const;

export const MELD_CACHE_PREFIX = "flow-meld-";
const MELD_STAGING_CACHE_PREFIX = "flow-meld-staging-";
export const MELD_CACHE_NAME = `${MELD_CACHE_PREFIX}${MELD_MODEL_SPEC.modelVersion}`;
export const MELD_STAGING_CACHE_NAME = `${MELD_STAGING_CACHE_PREFIX}${MELD_MODEL_SPEC.modelVersion}`;
export const MELD_LOCK_NAME = "flow:meld-worker";

export function cacheKeyUrl(fileName: string, origin = self.location.origin): string {
  return new URL(`/__meld-model/${MELD_MODEL_SPEC.modelVersion}/${fileName}`, origin).href;
}

export function resolveModelBaseUrl(): string {
  const env = (import.meta as { env?: Record<string, unknown> }).env;
  const devOverride =
    env?.DEV && typeof env.VITE_MELD_MODEL_BASE_URL === "string"
      ? env.VITE_MELD_MODEL_BASE_URL.trim()
      : "";
  const raw = devOverride || MELD_MODEL_SPEC.baseUrl;
  return raw.endsWith("/") ? raw : `${raw}/`;
}

/** Decimal megabytes, as macOS reports storage; every size the writer sees uses this unit. */
export function toMegabytes(bytes: number): number {
  return Math.max(0, Math.round(bytes / 1_000_000));
}

/** Clamped 0–100 download percentage shared by the pill, bubble, and Settings row. */
export function downloadProgress(receivedBytes: number, totalBytes: number): number {
  return Math.min(100, Math.max(0, Math.round((receivedBytes / Math.max(1, totalBytes)) * 100)));
}

/** The download size shown in copy, from the files themselves. */
export const MELD_DOWNLOAD_MB = toMegabytes(MELD_MODEL_SPEC.totalBytes);

/** Free-space requirement shown in storage-error copy, in decimal gigabytes. */
export const MELD_MIN_FREE_GB = Number(
  (MELD_MODEL_SPEC.minFreeQuotaBytes / 1_000_000_000).toFixed(1),
);
