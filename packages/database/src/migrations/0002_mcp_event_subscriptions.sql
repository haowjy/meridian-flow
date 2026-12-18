CREATE SEQUENCE "public"."connected_app_chat_handle" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "mcp_event_subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"connected_app_id" uuid NOT NULL,
	"grant_sid" text,
	"thread_id" uuid NOT NULL,
	"name" text NOT NULL,
	"arguments" jsonb NOT NULL,
	"callback_url" text NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"refresh_before" timestamp with time zone NOT NULL,
	"notified_seq" bigint DEFAULT 0 NOT NULL,
	"attempt_seq" bigint,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"claim_token" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_event_subscriptions" ADD CONSTRAINT "mcp_event_subscriptions_connected_app_id_connected_apps_id_fk" FOREIGN KEY ("connected_app_id") REFERENCES "public"."connected_apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_event_subscriptions" ADD CONSTRAINT "mcp_event_subscriptions_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_event_subscriptions_thread" ON "mcp_event_subscriptions" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "mcp_event_subscriptions_due" ON "mcp_event_subscriptions" USING btree ("next_attempt_at") WHERE "mcp_event_subscriptions"."next_attempt_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "threads_connected_app_handle" ON "threads" USING btree ("created_by_user_id",("metadata"->'mcpChangeLog'->>'handle')) WHERE "threads"."metadata" ? 'mcpChangeLog';
