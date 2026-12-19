import { z } from "zod";

export const PARAGRAPH_ORIGINS = ["typed", "pasted", "ai", "mixed", "unknown"] as const;
export const paragraphOriginSchema = z.enum(PARAGRAPH_ORIGINS);
export type ParagraphOrigin = z.infer<typeof paragraphOriginSchema>;

const meldBandSchema = z.enum(["low", "moderate", "high"]);
const meldBackendSchema = z.enum(["gpu", "cpu"]);

export const telemetryEventSchema = z.discriminatedUnion("event", [
  z.strictObject({
    event: z.literal("app_session_started"),
    properties: z.strictObject({
      viewportClass: z.enum(["desktop", "tablet", "mobile"]),
      locale: z.string().min(1).max(16),
      meldCapability: z.enum(["gpu", "cpu", "unsupported"]),
      meldUnsupportedReason: z
        .enum(["mobile", "low_memory", "no_fast_compute", "language"])
        .optional(),
      coresBucket: z.string().min(1).max(16),
      memoryBucket: z.string().min(1).max(16),
    }),
  }),
  z.strictObject({
    event: z.literal("meld_paragraph_scored"),
    properties: z.strictObject({
      score: z.number(),
      percent: z.number(),
      band: meldBandSchema,
      wordCount: z.number().int().nonnegative(),
      truncated: z.boolean(),
      backend: meldBackendSchema,
      modelVersion: z.string().min(1).max(64),
      scoringVersion: z.number().int().nonnegative(),
      origin: paragraphOriginSchema,
      originModel: z.string().min(1).max(128).optional(),
    }),
  }),
  z.strictObject({
    event: z.literal("meld_edited_then_rescored"),
    properties: z.strictObject({
      prevScore: z.number(),
      prevBand: meldBandSchema,
      newScore: z.number(),
      newBand: meldBandSchema,
      wordCountDelta: z.number().int(),
      backend: meldBackendSchema,
      modelVersion: z.string().min(1).max(64),
      origin: paragraphOriginSchema,
      originModel: z.string().min(1).max(128).optional(),
    }),
  }),
  z.strictObject({
    event: z.literal("meld_action"),
    properties: z.strictObject({
      action: z.enum(["ignore", "ignore_all", "restore_all", "ask_ai", "ask_ai_all"]),
      band: meldBandSchema.optional(),
      count: z.number().int().nonnegative().optional(),
      origin: paragraphOriginSchema.optional(),
      originModel: z.string().min(1).max(128).optional(),
    }),
  }),
  z.strictObject({
    event: z.literal("meld_init"),
    properties: z.strictObject({
      epRequested: meldBackendSchema,
      epUsed: meldBackendSchema,
      ortEntry: z.string().min(1).max(32),
      webgpuOk: z.boolean(),
      shaderF16: z.boolean(),
      crossOriginIsolated: z.boolean(),
      coresBucket: z.string().min(1).max(16),
      memoryBucket: z.string().min(1).max(16),
      initMs: z.number().nonnegative(),
    }),
  }),
  z.strictObject({
    event: z.literal("meld_model_fetch"),
    properties: z.strictObject({
      outcome: z.enum(["ok", "cached", "storage", "network", "verify", "cancelled"]),
      durationMs: z.number().nonnegative(),
      backend: meldBackendSchema,
    }),
  }),
  z.strictObject({
    event: z.literal("meld_fail"),
    properties: z.strictObject({
      stage: z.enum(["init", "score", "device_lost"]),
      reason: z.enum([
        "adapter_null",
        "device_lost",
        "kernel",
        "oom",
        "worker_dead",
        "timeout",
        "unknown",
      ]),
      backend: meldBackendSchema,
      fallbackTo: z.enum(["cpu", "none"]).optional(),
    }),
  }),
  z.strictObject({
    event: z.literal("meld_infer"),
    properties: z.strictObject({
      cold: z.boolean(),
      msBucket: z.string().min(1).max(16),
      backend: meldBackendSchema,
      wordCountBucket: z.string().min(1).max(16),
    }),
  }),
]);

export type TelemetryEvent = z.infer<typeof telemetryEventSchema>;

export const telemetryBatchSchema = z.strictObject({
  accountId: z.string().min(1),
  events: z.array(telemetryEventSchema).min(1).max(32),
});

export type TelemetryBatch = z.infer<typeof telemetryBatchSchema>;
