import { z } from "zod";
import {
  agentFindingSchema,
  agentsLevelSchema,
  agentsProjectIdSchema,
  saveOutcomeSchema,
} from "./save.js";

export const importDialectSchema = z.enum([
  "agent-skills",
  "claude",
  "codex",
  "cursor",
  "mars-native",
  "opencode",
]);

const hintSchema = z.union([
  z.strictObject({ dialect: importDialectSchema }),
  z.strictObject({ plugin: z.string().min(1) }),
]);
const pinSchema = z.object({
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  ref: z.string().min(1).nullable(),
  path: z.string(),
});
export const inspectImportRequestSchema = z
  .strictObject({
    url: z.string().min(1),
    hint: hintSchema.optional(),
    projectId: agentsProjectIdSchema.optional(),
    level: agentsLevelSchema,
  })
  .refine(({ level, projectId }) => level !== "project" || projectId !== undefined, {
    path: ["projectId"],
    message: "A project import needs a projectId",
  });

export const importPackageRequestSchema = inspectImportRequestSchema.safeExtend({
  pin: pinSchema,
  selection: z.array(z.string().min(1)).optional(),
});

export const importFetchFailureSchema = z.object({
  ok: z.literal(false),
  error: z.object({ code: z.string(), message: z.string() }),
});
const leftOutSchema = z.object({ path: z.string(), reason: z.string() });
const itemSchema = z.object({
  kind: z.enum(["agent", "skill"]),
  name: z.string(),
  description: z.string(),
  sourcePath: z.string(),
});

export const inspectImportResponseSchema = z.discriminatedUnion("ok", [
  importFetchFailureSchema,
  z.object({
    ok: z.literal(true),
    pin: pinSchema,
    title: z.string(),
    suggestedName: z.string(),
    plugin: z.string().nullable(),
    plugins: z.array(z.object({ name: z.string(), description: z.string() })),
    items: z.array(itemSchema),
    leftOut: z.array(leftOutSchema),
    findings: z.array(agentFindingSchema),
    dependencies: z.array(z.object({ name: z.string(), title: z.string() })),
    taken: z.array(z.object({ kind: itemSchema.shape.kind, name: z.string() })),
    tree: z.object({
      repo: z.string(),
      files: z.array(z.object({ path: z.string(), bytes: z.number() })),
      used: z.object({
        downloadBytes: z.number(),
        expandedBytes: z.number(),
        entries: z.number(),
        elapsedMs: z.number(),
      }),
    }),
  }),
]);

export const importPackageResponseSchema = z.discriminatedUnion("ok", [
  importFetchFailureSchema,
  z.object({
    ok: z.literal(true),
    packages: z.array(
      z.object({
        level: saveOutcomeSchema.shape.level,
        folder: z.string(),
        outcome: saveOutcomeSchema,
      }),
    ),
  }),
]);

export type ImportFetchFailure = z.infer<typeof importFetchFailureSchema>;
export type InspectImportRequest = z.infer<typeof inspectImportRequestSchema>;
export type InspectImportResponse = z.infer<typeof inspectImportResponseSchema>;
export type ImportPackageRequest = z.infer<typeof importPackageRequestSchema>;
export type ImportPackageResponse = z.infer<typeof importPackageResponseSchema>;
