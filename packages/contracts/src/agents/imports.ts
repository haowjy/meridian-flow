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
const importTargetFields = {
  url: z.string().min(1),
  hint: hintSchema.optional(),
  projectId: agentsProjectIdSchema.optional(),
  level: agentsLevelSchema,
};
const projectLevelCheck = ({ level, projectId }: { level: string; projectId?: string }) =>
  level !== "project" || projectId !== undefined;
const projectLevelError = {
  path: ["projectId"],
  message: "A project import needs a projectId",
};
export const inspectImportRequestSchema = z
  .strictObject({
    ...importTargetFields,
    pin: pinSchema.optional(),
    includeTree: z.boolean().optional(),
  })
  .refine(projectLevelCheck, projectLevelError);

export const importPackageRequestSchema = z
  .strictObject({
    ...importTargetFields,
    pin: pinSchema,
    selection: z.array(z.string().min(1)).optional(),
  })
  .refine(projectLevelCheck, projectLevelError);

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
    plugin: z.string().nullable(),
    plugins: z.array(z.object({ name: z.string(), description: z.string() })),
    items: z.array(itemSchema),
    leftOut: z.array(leftOutSchema),
    findings: z.array(agentFindingSchema),
    dependencies: z.array(
      z.object({ name: z.string(), title: z.string(), url: z.string().optional() }),
    ),
    taken: z.array(z.object({ kind: itemSchema.shape.kind, name: z.string() })),
    tree: z
      .object({
        repo: z.string(),
        files: z.array(z.object({ path: z.string(), bytes: z.number() })),
        used: z.object({
          downloadBytes: z.number(),
          expandedBytes: z.number(),
          entries: z.number(),
          elapsedMs: z.number(),
        }),
      })
      .optional(),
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
        textFiles: z.array(z.string()).optional(),
      }),
    ),
  }),
]);

export type ImportFetchFailure = z.infer<typeof importFetchFailureSchema>;
export type InspectImportRequest = z.infer<typeof inspectImportRequestSchema>;
export type InspectImportResponse = z.infer<typeof inspectImportResponseSchema>;
export type ImportPackageRequest = z.infer<typeof importPackageRequestSchema>;
export type ImportPackageResponse = z.infer<typeof importPackageResponseSchema>;

export const updateImportRequestSchema = z
  .strictObject({
    level: agentsLevelSchema,
    projectId: agentsProjectIdSchema.optional(),
    folder: z.string().regex(/^packages\/[^/]+\/$/),
  })
  .refine(({ level, projectId }) => level !== "project" || projectId !== undefined, {
    path: ["projectId"],
    message: "A project update needs a projectId",
  });
export const undoUpdateRequestSchema = updateImportRequestSchema;

const packageUpdateSchema = z.object({
  folder: z.string(),
  replaced: z.array(z.string()),
  created: z.array(z.string()),
  deleted: z.array(z.string()),
  keptEdited: z.array(z.string()),
  keptDeleted: z.array(z.string()),
  keptNewCollision: z.array(z.string()),
  keptUpstreamRemoved: z.array(z.string()),
  skipped: z.array(z.string()),
});

export const updateImportResponseSchema = z.union([
  importFetchFailureSchema,
  z.object({ ok: z.literal(true), status: z.literal("up-to-date"), packages: z.tuple([]) }),
  z.object({
    ok: z.literal(true),
    status: z.literal("updated"),
    packages: z.array(packageUpdateSchema),
  }),
]);

export const undoUpdateResponseSchema = z.discriminatedUnion("ok", [
  importFetchFailureSchema,
  z.object({ ok: z.literal(true), packages: z.array(z.string()) }),
]);

export const upstreamFileResponseSchema = z.object({
  text: z.string().nullable(),
  commit: z.string().nullable(),
  version: z.string().nullable(),
});

export type UpdateImportRequest = z.infer<typeof updateImportRequestSchema>;
export type UpdateImportResponse = z.infer<typeof updateImportResponseSchema>;
export type UndoUpdateRequest = z.infer<typeof undoUpdateRequestSchema>;
export type UndoUpdateResponse = z.infer<typeof undoUpdateResponseSchema>;
export type UpstreamFileResponse = z.infer<typeof upstreamFileResponseSchema>;
