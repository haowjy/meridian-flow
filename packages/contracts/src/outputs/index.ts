import { z } from "zod";

export const outputKind = z.enum([
  "review",
  "serial",
  "blog",
  "web-game",
  "roleplay",
  "video-export",
]);
export const outputAccess = z.enum(["public", "unlisted", "invite-only"]);
export const outputSlug = z
  .string()
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const outputTokenKind = z.enum(["unlisted", "invite"]);
export const outputCommentStatus = z.enum(["open", "resolved"]);

const title = z.string().trim().min(1).max(200);
const outputConfig = z.strictObject({
  allowComments: z.boolean().optional(),
  description: z.string().max(4000).optional(),
  entryPath: z.string().max(1024).optional(),
});
export const createOutputInput = z.strictObject({
  kind: outputKind,
  access: outputAccess,
  title,
  slug: outputSlug.nullable().optional(),
  includeNodeIds: z.array(z.uuid().transform((id) => id.toLowerCase())).max(10000),
  config: outputConfig.optional(),
});
export const updateOutputInput = createOutputInput.partial();
export const createOutputTokenInput = z.strictObject({
  kind: outputTokenKind,
  label: title,
  email: z.email().max(254).nullable().optional(),
  expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
export const outputCommentAnchor = z.strictObject({
  blockId: z.string().optional(),
  quote: z.string().optional(),
  prefix: z.string().optional(),
  suffix: z.string().optional(),
});
export const createOutputCommentInput = z.strictObject({
  itemKey: z.string().min(1).max(1024),
  parentId: z.uuid().nullable().optional(),
  authorName: title.optional(),
  anchor: outputCommentAnchor.default({}),
  body: z.string().refine((body) => body.trim().length > 0),
});
export const updateOutputCommentInput = z.strictObject({ status: outputCommentStatus });

export type OutputKind = z.infer<typeof outputKind>;
export type OutputAccess = z.infer<typeof outputAccess>;
export type OutputConfig = z.infer<typeof outputConfig>;
export type OutputTokenKind = z.infer<typeof outputTokenKind>;
export type OutputCommentAnchor = z.infer<typeof outputCommentAnchor>;
export type OutputCommentStatus = z.infer<typeof outputCommentStatus>;
export type CreateOutputInput = z.output<typeof createOutputInput>;
export type UpdateOutputInput = z.output<typeof updateOutputInput>;
export type CreateOutputTokenInput = z.output<typeof createOutputTokenInput>;
export type CreateOutputCommentInput = z.output<typeof createOutputCommentInput>;

export type OutputTargetSummary = {
  id: string;
  spaceId: string;
  kind: OutputKind;
  title: string;
  slug: string | null;
  access: OutputAccess;
  includeNodeIds: string[];
  publishedSnapshotId: string | null;
  config: OutputConfig;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
};

export type OutputTokenSummary = {
  id: string;
  outputTargetId: string;
  kind: OutputTokenKind;
  label: string;
  email: string | null;
  createdBy: string;
  createdAt: string;
  revokedAt: string | null;
  expiresAt: string | null;
};

export type SnapshotNavNode = { title: string; segment: string } & (
  | { kind: "folder" | "mount"; children: SnapshotNavNode[] }
  | { kind: "document" | "asset"; itemKey: string }
);

export type SpaceSnapshotManifest = {
  entryPath?: string;
  rootTreeVersion: string;
  mountedSpaces: { spaceId: string; alias: string; title: string; treeVersion: string }[];
  navTree: SnapshotNavNode[];
  documentVersions: Record<string, string>;
  excludedLinkCount: number;
};

export type SpaceSnapshotSummary = {
  id: string;
  spaceId: string;
  outputTargetId: string;
  versionNumber: number;
  createdBy: string;
  createdAt: string;
  manifest: SpaceSnapshotManifest;
};

export type SnapshotItemSummary = {
  itemKey: string;
  kind: "document" | "asset";
  title: string;
  mime: string | null;
  size: number | null;
  orderIndex: number;
};

export type OutputCommentSummary = {
  id: string;
  outputTargetId: string;
  snapshotId: string;
  itemKey: string;
  sourceDocumentId: string | null;
  parentId: string | null;
  authorUserId: string | null;
  authorName: string;
  anchor: OutputCommentAnchor;
  body: string;
  status: OutputCommentStatus;
  createdAt: string;
  updatedAt: string;
};

export type PublicOutput = {
  output: Pick<OutputTargetSummary, "kind" | "title" | "slug" | "access"> & {
    description: string | null;
  };
  snapshot: Pick<SpaceSnapshotSummary, "id" | "versionNumber" | "createdAt"> & {
    navTree: SnapshotNavNode[];
  };
  capabilities: { comments: boolean; rss: boolean };
};

export type PublicOutputItem = { item: SnapshotItemSummary & { markdown: string } };
export type PublicOutputComment = Omit<
  OutputCommentSummary,
  "outputTargetId" | "snapshotId" | "sourceDocumentId" | "authorUserId"
>;
export type PublicOutputComments = { comments: PublicOutputComment[] };

export * from "./play.js";
