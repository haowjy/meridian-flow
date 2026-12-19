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
FROM "documents" d WHERE d."id" = b."id" AND d."storage_url" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "tree_edit_receipts" DROP CONSTRAINT "tree_edit_receipts_op_valid";--> statement-breakpoint
ALTER TABLE "tree_edit_receipts" ADD CONSTRAINT "tree_edit_receipts_op_valid" CHECK ("tree_edit_receipts"."op" IN ('create','move','delete','restore','replace'));
