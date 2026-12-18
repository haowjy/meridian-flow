ALTER TABLE "draft_tree_nodes" ADD COLUMN "storage_url" text;--> statement-breakpoint
ALTER TABLE "draft_tree_nodes" ADD COLUMN "mime_type" text;--> statement-breakpoint
ALTER TABLE "draft_tree_nodes" ADD COLUMN "size_bytes" bigint;--> statement-breakpoint
ALTER TABLE "draft_tree_nodes" ADD COLUMN "has_preview" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "draft_tree_nodes" ADD COLUMN "image_width" integer;--> statement-breakpoint
ALTER TABLE "draft_tree_nodes" ADD COLUMN "image_height" integer;--> statement-breakpoint
ALTER TABLE "draft_tree_nodes" ADD COLUMN "preview_width" integer;--> statement-breakpoint
ALTER TABLE "draft_tree_nodes" ADD COLUMN "preview_height" integer;--> statement-breakpoint
ALTER TABLE "tree_nodes" ADD COLUMN "storage_url" text;--> statement-breakpoint
ALTER TABLE "tree_nodes" ADD COLUMN "mime_type" text;--> statement-breakpoint
ALTER TABLE "tree_nodes" ADD COLUMN "size_bytes" bigint;--> statement-breakpoint
ALTER TABLE "tree_nodes" ADD COLUMN "has_preview" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tree_nodes" ADD COLUMN "image_width" integer;--> statement-breakpoint
ALTER TABLE "tree_nodes" ADD COLUMN "image_height" integer;--> statement-breakpoint
ALTER TABLE "tree_nodes" ADD COLUMN "preview_width" integer;--> statement-breakpoint
ALTER TABLE "tree_nodes" ADD COLUMN "preview_height" integer;
--> statement-breakpoint
UPDATE "tree_nodes" t SET "storage_url" = d."storage_url", "mime_type" = d."mime_type",
  "size_bytes" = d."size_bytes", "has_preview" = d."has_preview", "image_width" = d."image_width",
  "image_height" = d."image_height", "preview_width" = d."preview_width",
  "preview_height" = d."preview_height"
FROM "documents" d WHERE d."id" = t."id" AND d."storage_url" IS NOT NULL;--> statement-breakpoint
UPDATE "draft_tree_nodes" b SET "storage_url" = d."storage_url", "mime_type" = d."mime_type",
  "size_bytes" = d."size_bytes", "has_preview" = d."has_preview", "image_width" = d."image_width",
  "image_height" = d."image_height", "preview_width" = d."preview_width",
  "preview_height" = d."preview_height"
FROM "documents" d WHERE d."id" = b."id" AND d."storage_url" IS NOT NULL;--> statement-breakpoint
-- A tree's list records name its files' bytes and the view rows hold them; only a document no tree
-- holds (a chat upload) keeps its bytes on its documents row.
UPDATE "documents" d SET "storage_url" = NULL, "mime_type" = NULL, "size_bytes" = NULL,
  "has_preview" = false, "image_width" = NULL, "image_height" = NULL, "preview_width" = NULL,
  "preview_height" = NULL
WHERE d."storage_url" IS NOT NULL AND EXISTS (SELECT 1 FROM "tree_node_ids" n WHERE n."id" = d."id");
