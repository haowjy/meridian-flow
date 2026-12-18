DROP INDEX "threads_mcp_changelog_active";--> statement-breakpoint
UPDATE "threads"
SET "metadata" = ("metadata" - 'mcpChangeLog') || jsonb_build_object('connectedApp', "metadata"->'mcpChangeLog')
WHERE "metadata" ? 'mcpChangeLog' AND NOT ("metadata" ? 'connectedApp');--> statement-breakpoint
UPDATE "threads"
SET "metadata" = "metadata" - 'mcpChangeLog'
WHERE "metadata" ? 'mcpChangeLog' AND "metadata" ? 'connectedApp';--> statement-breakpoint
CREATE INDEX "threads_connected_app_active" ON "threads" USING btree ("created_by_user_id","project_id") WHERE "threads"."deleted_at" IS NULL AND "threads"."metadata" ? 'connectedApp';
