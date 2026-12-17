import { z } from "zod";
import { agentPackageOf } from "./location.js";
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
const gitCommit = z.string().regex(/^[0-9a-f]{40}$/);
const uploadDigest = z.string().regex(/^[0-9a-f]{64}$/);
const githubRevision = z.strictObject({
  commit: gitCommit,
  path: z.string(),
  version: z.string().min(1).optional(),
});
const githubSource = { url: z.string().min(1) };
const localSource = { upload: z.string().min(1).max(255) };
const importTargetFields = {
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
const inspectFields = {
  ...importTargetFields,
  includeTree: z.boolean().optional(),
};
const importFields = {
  ...importTargetFields,
  selection: z.array(z.string().min(1)).optional(),
};
export const inspectImportRequestSchema = z
  .union([
    z.strictObject({ ...inspectFields, ...githubSource, revision: githubRevision.optional() }),
    z.strictObject({ ...inspectFields, ...localSource, digest: uploadDigest.optional() }),
  ])
  .refine(projectLevelCheck, projectLevelError);
export const importPackageRequestSchema = z
  .union([
    z.strictObject({ ...importFields, ...githubSource, revision: githubRevision.optional() }),
    z.strictObject({ ...importFields, ...localSource, digest: uploadDigest }),
  ])
  .refine(projectLevelCheck, projectLevelError);

export const importCommandRequestSchema = z
  .strictObject({
    ...importTargetFields,
    selection: importFields.selection,
    source: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("github"),
        url: githubSource.url,
        revision: githubRevision,
      }),
      z.strictObject({ kind: z.literal("upload"), digest: uploadDigest }),
    ]),
    uploadName: localSource.upload.optional(),
  })
  .refine(projectLevelCheck, projectLevelError)
  .refine(({ source, uploadName }) => (source.kind === "upload") === (uploadName !== undefined), {
    path: ["uploadName"],
    message: "An uploaded source needs a name",
  });
export type ImportCommandRequest = z.infer<typeof importCommandRequestSchema>;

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
const dependencySchema = z.object({
  folder: z.string(),
  title: z.string(),
  url: z.string().optional(),
  version: z.string().optional(),
  items: z
    .array(
      z.object({
        kind: itemSchema.shape.kind,
        name: z.string(),
        description: z.string(),
      }),
    )
    .default([]),
});
const levelTargetSchema = z.object({
  folder: z.string(),
  dependencies: z.array(dependencySchema),
});

export const inspectImportResponseSchema = z.discriminatedUnion("ok", [
  importFetchFailureSchema,
  z.object({
    ok: z.literal(true),
    revision: githubRevision.extend({ commit: z.union([gitCommit, uploadDigest]) }),
    title: z.string(),
    level: agentsLevelSchema,
    existing: z.array(z.object({ level: agentsLevelSchema, version: z.string().nullable() })),
    folder: z.string(),
    plugin: z.string().nullable(),
    plugins: z.array(z.object({ name: z.string(), description: z.string() })),
    items: z.array(itemSchema),
    leftOut: z.array(leftOutSchema),
    findings: z.array(agentFindingSchema),
    dependencies: z.array(dependencySchema),
    levels: z.object({
      user: levelTargetSchema,
      project: levelTargetSchema.optional(),
    }),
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

const packageUpdateSchema = z.object({
  folder: z.string(),
  change: z.enum(["added", "updated", "removed"]),
  replaced: z.array(z.string()),
  created: z.array(z.string()),
  deleted: z.array(z.string()),
  keptEdited: z.array(z.string()),
  keptDeleted: z.array(z.string()),
  keptNewCollision: z.array(z.string()),
  keptUpstreamRemoved: z.array(z.string()),
  skipped: z.array(z.string()),
});

const updateSuccessSchema = z.object({
  ok: z.literal(true),
  status: z.enum(["updated", "up-to-date"]),
  folder: z.string(),
  packages: z.array(packageUpdateSchema),
});
const importSuccessSchema = z.object({
  ok: z.literal(true),
  status: z.literal("imported"),
  folder: z.string(),
  packages: z.array(
    z.object({
      level: saveOutcomeSchema.shape.level,
      folder: z.string(),
      outcome: saveOutcomeSchema,
      textFiles: z.array(z.string()).optional(),
    }),
  ),
});

export const importPackageResponseSchema = z.union([
  importFetchFailureSchema,
  importSuccessSchema,
  updateSuccessSchema,
]);

export type ImportFetchFailure = z.infer<typeof importFetchFailureSchema>;
export type InspectImportRequest = z.infer<typeof inspectImportRequestSchema>;
export type InspectImportResponse = z.infer<typeof inspectImportResponseSchema>;
export type ImportPackageRequest = z.infer<typeof importPackageRequestSchema>;
export type ImportPackageResponse = z.infer<typeof importPackageResponseSchema>;

export const packageFolderRequestSchema = z
  .strictObject({
    level: agentsLevelSchema,
    projectId: agentsProjectIdSchema.optional(),
    folder: z.string().refine((folder) => agentPackageOf(folder)?.folder === folder),
  })
  .refine(({ level, projectId }) => level !== "project" || projectId !== undefined, {
    path: ["projectId"],
    message: "A project package needs a projectId",
  });

export const updateImportRequestSchema = z
  .strictObject({
    level: agentsLevelSchema,
    projectId: agentsProjectIdSchema.optional(),
    folder: z.string().refine((folder) => agentPackageOf(folder)?.folder === folder),
    dependenciesOnly: z.boolean().optional(),
  })
  .refine(({ level, projectId }) => level !== "project" || projectId !== undefined, {
    path: ["projectId"],
    message: "A project package needs a projectId",
  });

export const agentPackageUpdatesSchema = z.array(
  z.object({
    level: agentsLevelSchema,
    folder: z.string(),
    fromCommit: z.string(),
    version: z.string().nullable(),
  }),
);
export type AgentPackageUpdate = z.infer<typeof agentPackageUpdatesSchema>[number];

export const updateImportResponseSchema = z.union([importFetchFailureSchema, updateSuccessSchema]);

export const upstreamFileResponseSchema = z.object({
  text: z.string().nullable(),
  commit: z.string().nullable(),
  version: z.string().nullable(),
});

export type UpdateImportRequest = z.infer<typeof updateImportRequestSchema>;
export type UpdateImportResponse = z.infer<typeof updateImportResponseSchema>;
export type UpstreamFileResponse = z.infer<typeof upstreamFileResponseSchema>;

export const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
]);
export const MAX_IMPORT_UPLOAD_BYTES = 50 * 1024 * 1024;
