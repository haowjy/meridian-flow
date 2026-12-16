CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS btree_gin;
CREATE EXTENSION IF NOT EXISTS pg_bigm;
--> statement-breakpoint
CREATE TYPE "public"."stripe_refund_status" AS ENUM('pending', 'succeeded', 'terminal');--> statement-breakpoint
CREATE TABLE "agent_definition_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"package_revision_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"grammar_version" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"definition" jsonb,
	"diagnostics" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_definition_revisions_unavailable_says_why" CHECK ("agent_definition_revisions"."definition" IS NOT NULL OR jsonb_array_length("agent_definition_revisions"."diagnostics") > 0)
);
--> statement-breakpoint
CREATE TABLE "agent_package_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coordinate" text NOT NULL,
	"content_digest" text NOT NULL,
	"source" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_package_saves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"project_id" uuid,
	"folder" text NOT NULL,
	"package_revision_id" uuid,
	"undone_save_id" uuid,
	"saved_by" text DEFAULT 'writer' NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "agent_package_saves_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_package_saves_one_owner" CHECK (("agent_package_saves"."user_id" IS NULL) <> ("agent_package_saves"."project_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "thread_agent_bindings" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"definition_revision_id" uuid,
	"configuration" jsonb NOT NULL,
	"invocation_overlay" jsonb,
	"invoked_skills" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_agent_bindings_configuration_has_agent_graph" CHECK (("thread_agent_bindings"."configuration" ? 'agents') AND jsonb_typeof("thread_agent_bindings"."configuration" -> 'agents') = 'object')
);
--> statement-breakpoint
CREATE TABLE "event_journal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"turn_id" uuid,
	"seq" bigint NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"price_source" text DEFAULT 'computed' NOT NULL,
	"pricing_snapshot" jsonb,
	"input_tokens" integer DEFAULT 0,
	"output_tokens" integer DEFAULT 0,
	"reasoning_tokens" integer,
	"cache_read_tokens" integer,
	"cache_write_tokens" integer,
	"cache_reset" boolean DEFAULT false NOT NULL,
	"usage_breakdown" jsonb DEFAULT '{}'::jsonb,
	"cost_usd" numeric(12, 6),
	"millicredits" bigint,
	"stop_reason" text,
	"request_params" jsonb,
	"response_metadata" jsonb,
	"latency_ms" bigint,
	"request_message_count" integer NOT NULL,
	"request_started_at" timestamp with time zone,
	"predicted_cache_state" text NOT NULL,
	"predicted_cache_reason" text NOT NULL,
	"time_to_first_token_ms" bigint,
	"generation_ms" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "model_responses_price_source_valid" CHECK ("model_responses"."price_source" IN ('computed', 'estimated', 'unknown')),
	CONSTRAINT "model_responses_predicted_cache_state_valid" CHECK ("model_responses"."predicted_cache_state" IN ('warm', 'cold')),
	CONSTRAINT "model_responses_predicted_cache_reason_valid" CHECK ("model_responses"."predicted_cache_reason" IN ('reusable_prefix', 'no_response', 'model_changed', 'prompt_epoch', 'media_eviction', 'media_link_window', 'compaction', 'ttl_unknown', 'ttl_expired', 'summary_transcript', 'fork_cutoff', 'fork_bake_changed', 'facts_unavailable'))
);
--> statement-breakpoint
CREATE TABLE "project_handle_counters" (
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"n" integer NOT NULL,
	CONSTRAINT "project_handle_counters_project_id_kind_pk" PRIMARY KEY("project_id","kind"),
	CONSTRAINT "project_handle_counters_kind_valid" CHECK ("project_handle_counters"."kind" IN ('thread', 'work'))
);
--> statement-breakpoint
CREATE TABLE "prompt_bakes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_thread_id" uuid NOT NULL,
	"agent" jsonb,
	"work_binding" jsonb,
	"static_system_prompt" text NOT NULL,
	"baked_skill_slugs" jsonb NOT NULL,
	"baked_tools" jsonb NOT NULL,
	"baked_tool_access" jsonb,
	"baked_connections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "thread_documents" (
	"thread_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"relationship" text DEFAULT 'editing' NOT NULL,
	"first_touched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_touched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_documents_thread_id_document_id_pk" PRIMARY KEY("thread_id","document_id"),
	CONSTRAINT "thread_documents_relationship_valid" CHECK ("thread_documents"."relationship" IN ('editing', 'reading', 'created'))
);
--> statement-breakpoint
CREATE TABLE "thread_execution_reports" (
	"execution_turn_id" uuid PRIMARY KEY NOT NULL,
	"terminal_turn_id" uuid,
	"child_thread_id" uuid NOT NULL,
	"handle" text NOT NULL,
	"origin" text NOT NULL,
	"delivery_mode" text NOT NULL,
	"caller_thread_id" uuid,
	"caller_turn_id" uuid,
	"tool_call_id" text,
	"card_block_id" uuid,
	"agent_slug" text,
	"name" text,
	"capture" jsonb,
	"capture_tool_call_id" text,
	"outcome" text,
	"reason" text,
	"source" text,
	"summary" text,
	"payload" jsonb,
	"artifacts" jsonb,
	"cost_millicredits" bigint,
	"terminal_at" timestamp with time zone,
	"publication" text DEFAULT 'none' NOT NULL,
	"notice_withdrawn" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_execution_reports_origin_valid" CHECK ("thread_execution_reports"."origin" IN ('spawn','message','thread_run')),
	CONSTRAINT "thread_execution_reports_delivery_valid" CHECK ("thread_execution_reports"."delivery_mode" IN ('background_notification','direct','none')),
	CONSTRAINT "thread_execution_reports_origin_delivery_valid" CHECK (("thread_execution_reports"."origin" IN ('spawn','message') AND "thread_execution_reports"."delivery_mode" IN ('background_notification','direct')) OR ("thread_execution_reports"."origin" = 'thread_run' AND "thread_execution_reports"."delivery_mode" = 'none')),
	CONSTRAINT "thread_execution_reports_capture_call_coherent" CHECK (("thread_execution_reports"."capture" IS NULL AND "thread_execution_reports"."capture_tool_call_id" IS NULL) OR ("thread_execution_reports"."capture" IS NOT NULL AND "thread_execution_reports"."capture_tool_call_id" IS NOT NULL)),
	CONSTRAINT "thread_execution_reports_outcome_valid" CHECK ("thread_execution_reports"."outcome" IS NULL OR "thread_execution_reports"."outcome" IN ('succeeded','failed','cancelled')),
	CONSTRAINT "thread_execution_reports_source_valid" CHECK ("thread_execution_reports"."source" IS NULL OR "thread_execution_reports"."source" IN ('return_result','final_assistant','empty')),
	CONSTRAINT "thread_execution_reports_publication_valid" CHECK ("thread_execution_reports"."publication" IN ('none','pending','published')),
	CONSTRAINT "thread_execution_reports_pending_has_caller" CHECK ("thread_execution_reports"."publication" <> 'pending' OR "thread_execution_reports"."caller_thread_id" IS NOT NULL),
	CONSTRAINT "thread_execution_reports_terminal_coherent" CHECK (("thread_execution_reports"."outcome" IS NULL AND "thread_execution_reports"."terminal_at" IS NULL) OR ("thread_execution_reports"."outcome" IS NOT NULL AND "thread_execution_reports"."source" IS NOT NULL AND "thread_execution_reports"."summary" IS NOT NULL AND "thread_execution_reports"."terminal_at" IS NOT NULL)),
	CONSTRAINT "thread_execution_reports_publication_timestamp_coherent" CHECK (("thread_execution_reports"."publication" IN ('none','pending') AND "thread_execution_reports"."published_at" IS NULL) OR ("thread_execution_reports"."publication" = 'published' AND "thread_execution_reports"."published_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "thread_given_addresses" (
	"root_thread_id" uuid NOT NULL,
	"address_hash" text NOT NULL,
	"url" text NOT NULL,
	CONSTRAINT "thread_given_addresses_root_thread_id_address_hash_pk" PRIMARY KEY("root_thread_id","address_hash")
);
--> statement-breakpoint
CREATE TABLE "thread_hand_backs" (
	"request_id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"handed_back" uuid[] NOT NULL,
	"answered" uuid[] NOT NULL,
	"gone" uuid[] NOT NULL,
	"cancelled_execution_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "thread_inbox_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"seq" bigserial NOT NULL,
	"intent" text NOT NULL,
	"provenance" jsonb NOT NULL,
	"body" jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"enqueued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	"delivered_by_turn_id" uuid,
	"handed_back_by" uuid,
	CONSTRAINT "thread_inbox_messages_idem_unique" UNIQUE("thread_id","idempotency_key"),
	CONSTRAINT "thread_inbox_messages_hand_back" CHECK ("thread_inbox_messages"."handed_back_by" IS NULL OR ("thread_inbox_messages"."delivered_at" IS NOT NULL AND "thread_inbox_messages"."delivered_by_turn_id" IS NULL AND "thread_inbox_messages"."intent" = 'message')),
	CONSTRAINT "thread_inbox_messages_intent_valid" CHECK ("thread_inbox_messages"."intent" IN ('message','notice','control')),
	CONSTRAINT "thread_inbox_messages_provenance_valid" CHECK (("thread_inbox_messages"."provenance"->>'kind' IN ('writer','agent','child','system')) IS TRUE),
	CONSTRAINT "thread_inbox_messages_body_valid" CHECK ((CASE WHEN "thread_inbox_messages"."intent" = 'control' THEN ("thread_inbox_messages"."body"->>'kind' IN ('compact','ask_resolved') OR ("thread_inbox_messages"."body"->>'kind' = 'write_mode' AND "thread_inbox_messages"."body"->>'mode' IN ('direct','draft'))) ELSE "thread_inbox_messages"."body"->>'kind' IN ('text','context') END) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE "thread_media_inclusions" (
	"thread_id" uuid NOT NULL,
	"block_id" uuid NOT NULL,
	"part_index" integer NOT NULL,
	"decision_turn_id" uuid NOT NULL,
	"included" boolean NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_media_inclusions_thread_id_block_id_part_index_decision_turn_id_pk" PRIMARY KEY("thread_id","block_id","part_index","decision_turn_id")
);
--> statement-breakpoint
CREATE TABLE "thread_run_leases" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"execution_id" text NOT NULL,
	"bound_turn_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"adopted_message_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"turn_id" uuid,
	"holder_id" text NOT NULL,
	"phase" text DEFAULT 'generating' NOT NULL,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"current_tool" jsonb,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"renewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "thread_run_leases_phase_valid" CHECK ("thread_run_leases"."phase" IN ('generating','waiting','compacting'))
);
--> statement-breakpoint
CREATE TABLE "thread_user_state" (
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"is_favorite" boolean DEFAULT false NOT NULL,
	CONSTRAINT "thread_user_state_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "thread_works" (
	"thread_id" uuid NOT NULL,
	"work_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"is_primary" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_works_pk" PRIMARY KEY("thread_id","work_id")
);
--> statement-breakpoint
CREATE TABLE "threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"ref" text,
	"kind" text DEFAULT 'primary' NOT NULL,
	"initial_prompt_bake_id" uuid,
	"parent_thread_id" uuid,
	"root_thread_id" uuid NOT NULL,
	"draft_id" text,
	"origin_turn_id" uuid,
	"origin_type" text,
	"spawn_status" text,
	"spawn_depth" integer DEFAULT 0 NOT NULL,
	"active_leaf_turn_id" uuid,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"conversational_leaf_turn_id" uuid,
	"turn_count" integer DEFAULT 0 NOT NULL,
	"total_cost_usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"inbox_blocked_reason" text,
	"wake_fence_at" timestamp with time zone,
	"next_seq" bigint DEFAULT 0 NOT NULL,
	"ai_write_mode" text DEFAULT 'direct' NOT NULL,
	"model_override" text,
	"effort_override" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by_work_id" uuid,
	CONSTRAINT "threads_project_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "threads_visibility_valid" CHECK ("threads"."visibility" IN ('private', 'space')),
	CONSTRAINT "threads_no_self_parent" CHECK ("threads"."id" != "threads"."parent_thread_id"),
	CONSTRAINT "threads_draft_on_root" CHECK (("threads"."root_thread_id" = "threads"."id") = ("threads"."draft_id" IS NOT NULL)),
	CONSTRAINT "threads_spawn_depth_nonneg" CHECK ("threads"."spawn_depth" >= 0),
	CONSTRAINT "threads_next_seq_nonneg" CHECK ("threads"."next_seq" >= 0),
	CONSTRAINT "threads_ai_write_mode_valid" CHECK ("threads"."ai_write_mode" IN ('direct', 'draft')),
	CONSTRAINT "threads_kind_valid" CHECK ("threads"."kind" IN ('primary', 'subagent')),
	CONSTRAINT "threads_origin_type_valid" CHECK ("threads"."origin_type" IS NULL OR "threads"."origin_type" IN ('spawn', 'handoff', 'fork')),
	CONSTRAINT "threads_spawn_origin_subagent" CHECK ("threads"."origin_type" != 'spawn' OR "threads"."kind" = 'subagent'),
	CONSTRAINT "threads_spawn_origin_required_fields" CHECK ("threads"."origin_type" != 'spawn' OR ("threads"."kind" = 'subagent' AND "threads"."parent_thread_id" IS NOT NULL AND "threads"."origin_turn_id" IS NOT NULL AND "threads"."spawn_status" IS NOT NULL)),
	CONSTRAINT "threads_handoff_origin_turn_required" CHECK ("threads"."origin_type" <> 'handoff' OR "threads"."origin_turn_id" IS NOT NULL),
	CONSTRAINT "threads_handoff_fork_primary" CHECK ("threads"."origin_type" NOT IN ('handoff', 'fork') OR "threads"."kind" = 'primary'),
	CONSTRAINT "threads_fork_origin_required_fields" CHECK ("threads"."origin_type" != 'fork' OR "threads"."origin_turn_id" IS NOT NULL),
	CONSTRAINT "threads_organic_origin_fields_empty" CHECK ("threads"."origin_type" IS NOT NULL OR ("threads"."parent_thread_id" IS NULL AND "threads"."origin_turn_id" IS NULL AND "threads"."spawn_status" IS NULL)),
	CONSTRAINT "threads_spawn_status_subagent" CHECK ("threads"."spawn_status" IS NULL OR "threads"."kind" = 'subagent'),
	CONSTRAINT "threads_spawn_status_valid" CHECK ("threads"."spawn_status" IS NULL OR "threads"."spawn_status" IN ('running', 'succeeded', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "turn_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" uuid NOT NULL,
	"model_response_id" uuid,
	"block_type" text NOT NULL,
	"status" text DEFAULT 'complete' NOT NULL,
	"sequence" integer NOT NULL,
	"provider" text,
	"provider_data" jsonb,
	"model_text" text,
	"content" jsonb,
	"compact" text,
	"execution_side" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turn_blocks_status_valid" CHECK ("turn_blocks"."status" IN ('complete', 'partial')),
	CONSTRAINT "turn_blocks_block_type_valid" CHECK ("turn_blocks"."block_type" IN ('text', 'media', 'thinking', 'reasoning', 'tool_use', 'tool_result', 'custom'))
);
--> statement-breakpoint
CREATE TABLE "turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"reply_undo_command_id" uuid,
	"parent_turn_id" uuid,
	"position" integer NOT NULL,
	"prompt_bake_id" uuid,
	"compaction_model" text,
	"role" text NOT NULL,
	"origin" text NOT NULL,
	"runner_kind" text DEFAULT 'loop' NOT NULL,
	"external_session_ref" jsonb,
	"ai_write_mode" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"execution_id" uuid,
	"reserved_for_user_turn_ids" uuid[],
	"forgotten_by_turn_id" uuid,
	"finish_reason" text,
	"error" text,
	"model" text,
	"provider" text,
	"total_input_tokens" integer DEFAULT 0,
	"total_output_tokens" integer DEFAULT 0,
	"reasoning_tokens" integer,
	"cache_read_tokens" integer,
	"cache_write_tokens" integer,
	"total_cost_usd" numeric(12, 6) DEFAULT '0',
	"total_millicredits" bigint,
	"response_count" integer DEFAULT 0 NOT NULL,
	"request_params" jsonb,
	"response_metadata" jsonb,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "turns_thread_id_id_unique" UNIQUE("thread_id","id"),
	CONSTRAINT "turns_no_self_parent" CHECK ("turns"."parent_turn_id" IS NULL OR "turns"."parent_turn_id" != "turns"."id"),
	CONSTRAINT "turns_position_positive" CHECK ("turns"."position" > 0),
	CONSTRAINT "turns_role_valid" CHECK ("turns"."role" IN ('user', 'assistant', 'system', 'compaction')),
	CONSTRAINT "turns_origin_valid" CHECK ("turns"."origin" IN ('writer', 'assistant', 'system')),
	CONSTRAINT "turns_ai_write_mode_valid" CHECK ("turns"."ai_write_mode" IS NULL OR "turns"."ai_write_mode" IN ('direct', 'draft')),
	CONSTRAINT "turns_status_valid" CHECK ("turns"."status" IN ('pending', 'streaming', 'awaiting_answer', 'complete', 'cancelled', 'error')),
	CONSTRAINT "turns_compaction_model_required" CHECK ("turns"."role" != 'compaction' OR "turns"."status" != 'complete' OR "turns"."compaction_model" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "user_turn_admissions" (
	"thread_id" uuid NOT NULL,
	"submission_id" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"fingerprint" text,
	"state" text NOT NULL,
	"rejection_code" text,
	"user_turn_id" uuid,
	"run_state_version" text,
	"resume_after_seq" text,
	"snapshot_floor_next_seq" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_turn_admissions_thread_id_submission_id_pk" PRIMARY KEY("thread_id","submission_id"),
	CONSTRAINT "user_turn_admissions_state_valid" CHECK ("user_turn_admissions"."state" IN ('accepted', 'rejected', 'retired'))
);
--> statement-breakpoint
CREATE TABLE "credit_lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"original_amount_millicredits" bigint NOT NULL,
	"remaining_millicredits" bigint NOT NULL,
	"expires_at" timestamp with time zone,
	"stripe_grant_id" text,
	"stripe_subscription_id" text,
	"refund_revoked_millicredits" bigint DEFAULT 0 NOT NULL,
	"grant_reason" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_lots_original_positive" CHECK ("credit_lots"."original_amount_millicredits" > 0),
	CONSTRAINT "credit_lots_source_type" CHECK ("credit_lots"."source_type" IN ('purchase', 'grant', 'subscription', 'debt')),
	CONSTRAINT "credit_lots_source_stripe" CHECK ("credit_lots"."source_type" IN ('purchase', 'subscription') OR "credit_lots"."stripe_grant_id" IS NULL),
	CONSTRAINT "credit_lots_grant_reason" CHECK ("credit_lots"."source_type" IN ('grant', 'subscription') OR "credit_lots"."grant_reason" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "credit_refunds" (
	"stripe_refund_id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"stripe_grant_id" text NOT NULL,
	"charged_minor" bigint NOT NULL,
	"amount_minor" bigint NOT NULL,
	"status" "stripe_refund_status" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"transaction_type" text NOT NULL,
	"amount_millicredits" bigint NOT NULL,
	"lot_id" uuid,
	"consumption_group_id" uuid,
	"usage_event_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_transactions_nonzero" CHECK ("credit_transactions"."amount_millicredits" != 0),
	CONSTRAINT "credit_transactions_transaction_type_valid" CHECK ("credit_transactions"."transaction_type" IN ('purchase', 'grant', 'consumption', 'expiration', 'refund')),
	CONSTRAINT "credit_transactions_consumption_group" CHECK ("credit_transactions"."transaction_type" != 'consumption' OR "credit_transactions"."consumption_group_id" IS NOT NULL),
	CONSTRAINT "credit_transactions_consumption_usage_event" CHECK ("credit_transactions"."transaction_type" != 'consumption' OR "credit_transactions"."usage_event_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "ended_stripe_subscriptions" (
	"stripe_subscription_id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"ended_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_edit_wid_counters" (
	"document_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"next_wid" integer NOT NULL,
	CONSTRAINT "agent_edit_wid_counters_document_id_thread_id_pk" PRIMARY KEY("document_id","thread_id")
);
--> statement-breakpoint
CREATE TABLE "commands" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"account_id" uuid NOT NULL,
	"project_id" uuid,
	"thread_id" uuid,
	"request_digest" text,
	"outcome" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_block_rooms" (
	"room_id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "document_block_rooms_room_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"document_id" uuid NOT NULL,
	"block_order" text[] NOT NULL,
	"word_count" integer NOT NULL,
	"properties" jsonb,
	"document_hash" "bytea" NOT NULL,
	"cut_content_seq" bigint NOT NULL,
	"cut_location_version" bigint NOT NULL,
	"extractor_version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_blocks" (
	"room_id" bigint NOT NULL,
	"block_id" text NOT NULL,
	"text" text NOT NULL,
	"content_hash" "bytea" NOT NULL,
	CONSTRAINT "document_blocks_room_id_block_id_pk" PRIMARY KEY("room_id","block_id")
);
--> statement-breakpoint
CREATE TABLE "pending_notices" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"thread_id" uuid NOT NULL,
	"message" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tree_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"user_id" uuid,
	"work_id" uuid,
	"root_thread_id" uuid,
	CONSTRAINT "tree_lists_one_owner" CHECK (num_nonnulls("tree_lists"."project_id", "tree_lists"."user_id", "tree_lists"."work_id", "tree_lists"."root_thread_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "document_links" (
	"source_document_id" uuid NOT NULL,
	"link_key" text NOT NULL,
	"target_document_id" uuid,
	"ahead_id" uuid,
	"address" text,
	"occurrences" integer NOT NULL,
	"first" boolean DEFAULT false NOT NULL,
	CONSTRAINT "document_links_source_document_id_link_key_pk" PRIMARY KEY("source_document_id","link_key")
);
--> statement-breakpoint
CREATE TABLE "document_originals" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"original_document_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_previous_locations" (
	"list_id" uuid NOT NULL,
	"path" text NOT NULL,
	"document_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_successions" (
	"old_document_id" uuid PRIMARY KEY NOT NULL,
	"new_document_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_successions_distinct" CHECK ("document_successions"."old_document_id" <> "document_successions"."new_document_id")
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"user_id" uuid,
	"storage_url" text,
	"mime_type" text,
	"size_bytes" bigint,
	"has_preview" boolean DEFAULT false NOT NULL,
	"image_width" integer,
	"image_height" integer,
	"preview_width" integer,
	"preview_height" integer,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"content_purged_at" timestamp with time zone,
	"in_no_view_since" timestamp with time zone,
	"schema_version" integer DEFAULT 4003000 NOT NULL,
	"content_seq" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "documents_stored_mime_type" CHECK ("documents"."storage_url" IS NULL OR "documents"."mime_type" IS NOT NULL),
	CONSTRAINT "documents_size_bytes_nonneg" CHECK ("documents"."size_bytes" IS NULL OR "documents"."size_bytes" >= 0),
	CONSTRAINT "documents_image_dimensions" CHECK (("documents"."image_width" IS NULL AND "documents"."image_height" IS NULL) OR ("documents"."image_width" IS NOT NULL AND "documents"."image_height" IS NOT NULL AND "documents"."image_width" > 0 AND "documents"."image_height" > 0)),
	CONSTRAINT "documents_preview_dimensions" CHECK (("documents"."preview_width" IS NULL AND "documents"."preview_height" IS NULL) OR ("documents"."preview_width" IS NOT NULL AND "documents"."preview_height" IS NOT NULL AND "documents"."preview_width" > 0 AND "documents"."preview_height" > 0)),
	CONSTRAINT "documents_one_owner" CHECK (num_nonnulls("documents"."project_id", "documents"."user_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "link_ahead_refs" (
	"ahead_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid,
	"user_id" uuid,
	"mount" text NOT NULL,
	"work_id" uuid,
	"root_thread_id" uuid,
	"chat_thread_id" uuid,
	"path" text NOT NULL,
	"settled_document_id" uuid,
	"draft_bindings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "link_ahead_refs_mount_valid" CHECK ("link_ahead_refs"."mount" IN ('space', 'home', 'scratch', 'uploads')),
	CONSTRAINT "link_ahead_refs_one_holder" CHECK (num_nonnulls("link_ahead_refs"."project_id", "link_ahead_refs"."user_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_personal" boolean DEFAULT false NOT NULL,
	"tree_list_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"system_prompt" text,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "projects_tree_list_id_unique" UNIQUE("tree_list_id")
);
--> statement-breakpoint
CREATE TABLE "space_mounts" (
	"node_id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"target_space_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "space_mounts_mode_valid" CHECK ("space_mounts"."mode" IN ('read', 'edit'))
);
--> statement-breakpoint
CREATE TABLE "upload_intakes" (
	"project_id" uuid NOT NULL,
	"intake_id" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"owner_thread_id" uuid,
	"document_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"mime_type" text NOT NULL,
	"final_path" text,
	"object_key" text NOT NULL,
	"file_type" text,
	"size_bytes" bigint NOT NULL,
	"state" text DEFAULT 'reserved' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "upload_intakes_project_intake_unique" UNIQUE("project_id","intake_id"),
	CONSTRAINT "upload_intakes_document_unique" UNIQUE("document_id"),
	CONSTRAINT "upload_intakes_state_valid" CHECK ("upload_intakes"."state" IN ('reserved', 'object_stored', 'finalized'))
);
--> statement-breakpoint
CREATE TABLE "works" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"handle" text,
	"is_no_work" boolean DEFAULT false NOT NULL,
	"goal" text,
	"status" text,
	"archived_at" timestamp with time zone,
	"default_ai_write_mode" text DEFAULT 'direct' NOT NULL,
	"entity_revision" bigint DEFAULT 1 NOT NULL,
	"pending_document_count" integer DEFAULT 0 NOT NULL,
	"pending_folder_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "works_project_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "works_name_nonempty" CHECK (btrim("works"."name") <> ''),
	CONSTRAINT "works_no_work_handle" CHECK (("works"."is_no_work" AND "works"."handle" IS NULL) OR (NOT "works"."is_no_work" AND "works"."handle" IS NOT NULL)),
	CONSTRAINT "works_no_work_not_archived" CHECK (NOT "works"."is_no_work" OR "works"."archived_at" IS NULL),
	CONSTRAINT "works_handle_valid" CHECK ("works"."handle" IS NULL OR "works"."handle" ~ '^w[1-9][0-9]*$'),
	CONSTRAINT "works_default_ai_write_mode_valid" CHECK ("works"."default_ai_write_mode" IN ('direct', 'draft'))
);
--> statement-breakpoint
CREATE TABLE "document_edit_parts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"edit_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"targets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"delta" jsonb,
	"origin" jsonb NOT NULL,
	"edit" jsonb,
	CONSTRAINT "document_edit_parts_ordinal_valid" CHECK ("document_edit_parts"."ordinal" >= 0),
	CONSTRAINT "document_edit_parts_origin_valid" CHECK ("document_edit_parts"."origin"->>'kind' = 'live' OR ("document_edit_parts"."origin"->>'kind' = 'fork' AND "document_edit_parts"."origin"->>'draftId' IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "document_edits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"thread_id" uuid,
	"turn_id" uuid,
	"response_id" text,
	"command_id" uuid,
	"tool_call_id" text,
	"actor" text NOT NULL,
	"actor_user_id" uuid,
	"w_id" integer,
	"kind" text NOT NULL,
	"action_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_edits_actor_valid" CHECK ("document_edits"."actor" IN ('agent','human','system')),
	CONSTRAINT "document_edits_kind_valid" CHECK ("document_edits"."kind" IN ('write','undo','revert','apply','discard'))
);
--> statement-breakpoint
CREATE TABLE "tree_edit_receipt_nodes" (
	"receipt_id" uuid NOT NULL,
	"thread_id" uuid,
	"node_id" uuid NOT NULL,
	"w_id" integer NOT NULL,
	"copied_from" text,
	"before_at" text,
	"after_at" text,
	CONSTRAINT "tree_edit_receipt_nodes_receipt_id_node_id_pk" PRIMARY KEY("receipt_id","node_id")
);
--> statement-breakpoint
CREATE TABLE "tree_edit_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "tree_edit_receipts_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"thread_id" uuid,
	"turn_id" uuid,
	"response_id" text,
	"command_id" uuid,
	"tool_call_id" text,
	"node_id" uuid NOT NULL,
	"records" jsonb NOT NULL,
	"op" text NOT NULL,
	"kind" text DEFAULT 'write' NOT NULL,
	"reverses" uuid,
	"draft_id" text,
	"shown_at" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tree_edit_receipts_op_valid" CHECK ("tree_edit_receipts"."op" IN ('create','move','delete','restore')),
	CONSTRAINT "tree_edit_receipts_kind_valid" CHECK ("tree_edit_receipts"."kind" IN ('write','undo','redo')),
	CONSTRAINT "tree_edit_receipts_reverses_valid" CHECK (("tree_edit_receipts"."kind" = 'write') = ("tree_edit_receipts"."reverses" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"work_id" uuid,
	"is_default" boolean DEFAULT false NOT NULL,
	"name" text,
	"deleted_at" timestamp with time zone,
	"pending_document_count" integer DEFAULT 0 NOT NULL,
	"pending_folder_count" integer DEFAULT 0 NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drafts_id_shape" CHECK ("drafts"."id" ~ '^[0-9a-z]{12}$')
);
--> statement-breakpoint
CREATE TABLE "import_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"import_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"spec" jsonb NOT NULL,
	"kind" text NOT NULL,
	"entry_id" integer,
	"state" text NOT NULL,
	"reason" text,
	"changed_after_upload" boolean DEFAULT false NOT NULL,
	"storage_url" text,
	"object_key" text,
	"converted_key" text,
	"received_size" bigint,
	"sha256" text,
	"ahead" jsonb
);
--> statement-breakpoint
CREATE TABLE "imports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid,
	"work_id" uuid,
	"user_id" uuid NOT NULL,
	"destination_uri" text NOT NULL,
	"folder_id" uuid,
	"roots" jsonb NOT NULL,
	"placement" jsonb,
	"fingerprint" text NOT NULL,
	"state" text NOT NULL,
	"counts" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"claims_without_progress" integer DEFAULT 0 NOT NULL,
	"fell_back" boolean DEFAULT false NOT NULL,
	"reason" text,
	"revealed_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	"objects_swept_at" timestamp with time zone,
	"final_sweep_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "document_forks" (
	"draft_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"pending" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"empty_since" timestamp with time zone,
	"change_count" integer DEFAULT 0 NOT NULL,
	"writer_wrote" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_forks_draft_id_document_id_pk" PRIMARY KEY("draft_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "document_snapshots" (
	"room_key" text NOT NULL,
	"doc_key" text NOT NULL,
	"snapshot" "bytea" NOT NULL,
	"frontiers" jsonb NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"history_mark" jsonb NOT NULL,
	"history_mark_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_snapshots_room_key_doc_key_pk" PRIMARY KEY("room_key","doc_key")
);
--> statement-breakpoint
CREATE TABLE "connected_apps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"client_label" text NOT NULL,
	"active_sids" text[] DEFAULT '{}'::text[] NOT NULL,
	"revoked_sids" text[] DEFAULT '{}'::text[] NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mcp_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"turn_id" uuid NOT NULL,
	"model_response_id" uuid NOT NULL,
	"tool_call_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"connection_id" uuid NOT NULL,
	"pin_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"arguments" jsonb NOT NULL,
	"outcome_kind" text,
	"reply_ref" jsonb,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mcp_connection_tokens" (
	"connection_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"ciphertext" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_connection_tokens_connection_id_account_id_pk" PRIMARY KEY("connection_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "mcp_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"project_id" uuid,
	"name" text NOT NULL,
	"spec" jsonb NOT NULL,
	"selected_tool_names" text[],
	"pin_pending" boolean DEFAULT false NOT NULL,
	"current_pin_id" uuid,
	"settings_version" integer DEFAULT 1 NOT NULL,
	"status" text,
	"status_reason" text,
	"status_version" integer,
	"status_started_at" timestamp with time zone,
	"check_finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "mcp_connections_name_valid" CHECK ("mcp_connections"."name" ~ '^[A-Za-z0-9_-]{1,40}$'),
	CONSTRAINT "mcp_connections_status_valid" CHECK ("mcp_connections"."status" IS NULL OR "mcp_connections"."status" IN ('connected', 'unreachable', 'needs_sign_in'))
);
--> statement-breakpoint
CREATE TABLE "mcp_pins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"pin" jsonb NOT NULL,
	"pin_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "observation_frontiers" (
	"source_block_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"room_key" text NOT NULL,
	"snapshot" "bytea" NOT NULL,
	"recorded_seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "observation_frontiers_recorded_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	CONSTRAINT "observation_frontiers_source_block_id_room_key_pk" PRIMARY KEY("source_block_id","room_key")
);
--> statement-breakpoint
CREATE TABLE "thread_shown_links" (
	"project_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"ref" text NOT NULL,
	"address" text NOT NULL,
	"holder_uri" text NOT NULL,
	"view" text NOT NULL,
	"showing_digest" text NOT NULL,
	"turn_id" uuid NOT NULL,
	"seq" bigserial NOT NULL,
	CONSTRAINT "thread_shown_links_pk" PRIMARY KEY("thread_id","document_id","showing_digest","turn_id"),
	CONSTRAINT "thread_shown_links_digest_valid" CHECK ("thread_shown_links"."showing_digest" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "output_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"output_target_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"source_document_id" uuid,
	"parent_id" uuid,
	"author_user_id" uuid,
	"author_name" text NOT NULL,
	"anchor" jsonb NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "output_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"slug" text,
	"access" text NOT NULL,
	"include_node_ids" jsonb NOT NULL,
	"published_snapshot_id" uuid,
	"config" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "output_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"output_target_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"token_hash" text NOT NULL,
	"label" text NOT NULL,
	"email" text,
	"created_by" uuid NOT NULL,
	"revoked_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "output_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "play_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"output_target_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"player_user_id" uuid,
	"player_token_hash" text,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "play_sessions_player_token_hash_unique" UNIQUE("player_token_hash"),
	CONSTRAINT "play_sessions_kind_valid" CHECK ("play_sessions"."kind" IN ('web-game', 'roleplay')),
	CONSTRAINT "play_sessions_guest_token_valid" CHECK ("play_sessions"."player_token_hash" IS NULL OR ("play_sessions"."player_user_id" IS NULL AND "play_sessions"."kind" = 'web-game'))
);
--> statement-breakpoint
CREATE TABLE "space_snapshot_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"kind" text NOT NULL,
	"source_space_id" uuid NOT NULL,
	"source_document_id" uuid,
	"node_id" text NOT NULL,
	"title" text NOT NULL,
	"markdown" text,
	"filetype" text,
	"storage_key" text,
	"mime" text,
	"size" integer,
	"order_index" integer NOT NULL,
	CONSTRAINT "space_snapshot_items_key" UNIQUE("snapshot_id","item_key")
);
--> statement-breakpoint
CREATE TABLE "space_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"output_target_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"manifest" jsonb NOT NULL,
	CONSTRAINT "space_snapshots_target_version" UNIQUE("output_target_id","version_number")
);
--> statement-breakpoint
CREATE TABLE "provider_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"kind" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"ciphertext" text,
	"key_hint" text,
	"status" text NOT NULL,
	"status_reason" text,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_credentials_kind_valid" CHECK ("provider_credentials"."kind" IN ('api_key')),
	CONSTRAINT "provider_credentials_ciphertext_not_null" CHECK ("provider_credentials"."ciphertext" IS NOT NULL),
	CONSTRAINT "provider_credentials_status_valid" CHECK ("provider_credentials"."status" IN ('unchecked', 'accepted', 'invalid', 'out_of_credit', 'error'))
);
--> statement-breakpoint
CREATE TABLE "provider_routing" (
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"route" text DEFAULT 'flow' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_routing_user_id_provider_pk" PRIMARY KEY("user_id","provider"),
	CONSTRAINT "provider_routing_route_valid" CHECK ("provider_routing"."route" IN ('flow', 'api_key'))
);
--> statement-breakpoint
CREATE TABLE "user_recent_documents" (
	"user_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_recent_documents_pk" PRIMARY KEY("user_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "project_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"source_path" text NOT NULL,
	"results_uri" text NOT NULL,
	"storage_url" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"root_thread_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"turn_id" uuid NOT NULL,
	"deleted_by_work_id" uuid,
	"tool_call_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_results_size_bytes_nonneg" CHECK ("project_results"."size_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "space_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"role" text NOT NULL,
	"token_hash" text NOT NULL,
	"invited_email" text,
	"created_by" uuid NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"accepted_by" uuid,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "space_invites_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "space_invites_role_valid" CHECK ("space_invites"."role" IN ('read', 'comment', 'edit'))
);
--> statement-breakpoint
CREATE TABLE "space_members" (
	"space_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"invited_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "space_members_space_id_user_id_pk" PRIMARY KEY("space_id","user_id"),
	CONSTRAINT "space_members_role_valid" CHECK ("space_members"."role" IN ('read', 'comment', 'edit', 'owner'))
);
--> statement-breakpoint
CREATE TABLE "asks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"asking_turn_id" uuid NOT NULL,
	"execution_id" uuid NOT NULL,
	"tool_calls" jsonb NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"resolution" jsonb,
	"submission_id" text,
	"continuation" text,
	"continuation_turn_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "asks_status_valid" CHECK ("asks"."status" IN ('pending', 'open', 'answered', 'cancelled')),
	CONSTRAINT "asks_resolution_coherent" CHECK (("asks"."status" IN ('pending', 'open') AND "asks"."resolution" IS NULL AND "asks"."resolved_at" IS NULL) OR ("asks"."status" IN ('answered', 'cancelled') AND "asks"."resolution" IS NOT NULL AND "asks"."resolved_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "draft_tree_nodes" (
	"draft_id" text NOT NULL,
	"id" uuid NOT NULL,
	"list_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"suffix" text,
	"segment" text GENERATED ALWAYS AS (name || coalesce('~' || suffix, '')) STORED,
	"extension" text DEFAULT '' NOT NULL,
	"file_type" text,
	"kind_in_tree" text NOT NULL,
	"rank" text NOT NULL,
	"deleted" boolean NOT NULL,
	"exists_only_in_draft" boolean NOT NULL,
	"changed" boolean NOT NULL,
	CONSTRAINT "draft_tree_nodes_draft_id_id_pk" PRIMARY KEY("draft_id","id"),
	CONSTRAINT "draft_tree_nodes_kind_valid" CHECK ("draft_tree_nodes"."kind" IN ('folder', 'document', 'mount')),
	CONSTRAINT "draft_tree_nodes_kind_in_tree_valid" CHECK ("draft_tree_nodes"."kind_in_tree" IN ('normal', 'hidden', 'comment', 'note')),
	CONSTRAINT "draft_tree_nodes_file_type_of_document" CHECK (("draft_tree_nodes"."kind" = 'document') = ("draft_tree_nodes"."file_type" IS NOT NULL)),
	CONSTRAINT "draft_tree_nodes_rank_present" CHECK ("draft_tree_nodes"."rank" <> '')
);
--> statement-breakpoint
CREATE TABLE "tree_node_ids" (
	"id" uuid PRIMARY KEY NOT NULL,
	"list_id" uuid NOT NULL,
	CONSTRAINT "tree_node_ids_id_list" UNIQUE("id","list_id")
);
--> statement-breakpoint
CREATE TABLE "tree_nodes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"list_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"suffix" text,
	"segment" text GENERATED ALWAYS AS (name || coalesce('~' || suffix, '')) STORED,
	"extension" text DEFAULT '' NOT NULL,
	"stem" text GENERATED ALWAYS AS (CASE WHEN extension <> '' THEN left(name, -(length(extension) + 1)) ELSE name END) STORED,
	"file_type" text,
	"kind_in_tree" text NOT NULL,
	"rank" text NOT NULL,
	"location_version" bigint DEFAULT 0 NOT NULL,
	"trash_record" text,
	"trashed_at" timestamp with time zone,
	"trashed_by" text,
	CONSTRAINT "tree_nodes_id_list" UNIQUE("id","list_id"),
	CONSTRAINT "tree_nodes_kind_valid" CHECK ("tree_nodes"."kind" IN ('folder', 'document', 'mount')),
	CONSTRAINT "tree_nodes_kind_in_tree_valid" CHECK ("tree_nodes"."kind_in_tree" IN ('normal', 'hidden', 'comment', 'note')),
	CONSTRAINT "tree_nodes_file_type_of_document" CHECK (("tree_nodes"."kind" = 'document') = ("tree_nodes"."file_type" IS NOT NULL)),
	CONSTRAINT "tree_nodes_rank_present" CHECK ("tree_nodes"."rank" <> ''),
	CONSTRAINT "tree_nodes_trash_shape" CHECK (("tree_nodes"."trash_record" IS NULL) = ("tree_nodes"."trashed_at" IS NULL)),
	CONSTRAINT "tree_nodes_trashed_by_shape" CHECK ("tree_nodes"."trashed_by" IS NULL OR "tree_nodes"."trash_record" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "user_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"preferences" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tree_list_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"external_id" text NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"avatar_url" text,
	"writing_pack_given_at" timestamp with time zone,
	"stripe_customer_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_tree_list_id_unique" UNIQUE("tree_list_id"),
	CONSTRAINT "users_external_id_unique" UNIQUE("external_id"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "agent_definition_revisions" ADD CONSTRAINT "agent_definition_revisions_package_revision_id_agent_package_revisions_id_fk" FOREIGN KEY ("package_revision_id") REFERENCES "public"."agent_package_revisions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_package_saves" ADD CONSTRAINT "agent_package_saves_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_package_saves" ADD CONSTRAINT "agent_package_saves_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_package_saves" ADD CONSTRAINT "agent_package_saves_package_revision_id_agent_package_revisions_id_fk" FOREIGN KEY ("package_revision_id") REFERENCES "public"."agent_package_revisions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_agent_bindings" ADD CONSTRAINT "thread_agent_bindings_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_agent_bindings" ADD CONSTRAINT "thread_agent_bindings_definition_revision_id_agent_definition_revisions_id_fk" FOREIGN KEY ("definition_revision_id") REFERENCES "public"."agent_definition_revisions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_journal" ADD CONSTRAINT "event_journal_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_journal" ADD CONSTRAINT "event_journal_turn_id_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."turns"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_responses" ADD CONSTRAINT "model_responses_turn_id_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_handle_counters" ADD CONSTRAINT "project_handle_counters_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_bakes" ADD CONSTRAINT "prompt_bakes_owner_thread_id_threads_id_fk" FOREIGN KEY ("owner_thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_documents" ADD CONSTRAINT "thread_documents_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_documents" ADD CONSTRAINT "thread_documents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_execution_reports" ADD CONSTRAINT "thread_execution_reports_execution_turn_id_turns_id_fk" FOREIGN KEY ("execution_turn_id") REFERENCES "public"."turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_execution_reports" ADD CONSTRAINT "thread_execution_reports_terminal_turn_id_turns_id_fk" FOREIGN KEY ("terminal_turn_id") REFERENCES "public"."turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_execution_reports" ADD CONSTRAINT "thread_execution_reports_child_thread_id_threads_id_fk" FOREIGN KEY ("child_thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_execution_reports" ADD CONSTRAINT "thread_execution_reports_caller_thread_id_threads_id_fk" FOREIGN KEY ("caller_thread_id") REFERENCES "public"."threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_execution_reports" ADD CONSTRAINT "thread_execution_reports_caller_turn_id_turns_id_fk" FOREIGN KEY ("caller_turn_id") REFERENCES "public"."turns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_execution_reports" ADD CONSTRAINT "thread_execution_reports_card_block_id_turn_blocks_id_fk" FOREIGN KEY ("card_block_id") REFERENCES "public"."turn_blocks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_execution_reports" ADD CONSTRAINT "thread_execution_reports_child_turn_fk" FOREIGN KEY ("child_thread_id","execution_turn_id") REFERENCES "public"."turns"("thread_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_given_addresses" ADD CONSTRAINT "thread_given_addresses_root_thread_id_threads_id_fk" FOREIGN KEY ("root_thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_hand_backs" ADD CONSTRAINT "thread_hand_backs_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_inbox_messages" ADD CONSTRAINT "thread_inbox_messages_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_inbox_messages" ADD CONSTRAINT "thread_inbox_messages_handed_back_by_fk" FOREIGN KEY ("handed_back_by") REFERENCES "public"."thread_hand_backs"("request_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_media_inclusions" ADD CONSTRAINT "thread_media_inclusions_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_media_inclusions" ADD CONSTRAINT "thread_media_inclusions_block_id_turn_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."turn_blocks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_media_inclusions" ADD CONSTRAINT "thread_media_inclusions_decision_turn_id_turns_id_fk" FOREIGN KEY ("decision_turn_id") REFERENCES "public"."turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_run_leases" ADD CONSTRAINT "thread_run_leases_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_user_state" ADD CONSTRAINT "thread_user_state_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_user_state" ADD CONSTRAINT "thread_user_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_works" ADD CONSTRAINT "thread_works_project_thread_same_project_fk" FOREIGN KEY ("project_id","thread_id") REFERENCES "public"."threads"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_works" ADD CONSTRAINT "thread_works_project_work_same_project_fk" FOREIGN KEY ("project_id","work_id") REFERENCES "public"."works"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_initial_prompt_bake_id_prompt_bakes_id_fk" FOREIGN KEY ("initial_prompt_bake_id") REFERENCES "public"."prompt_bakes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_draft_id_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."drafts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_origin_turn_id_turns_id_fk" FOREIGN KEY ("origin_turn_id") REFERENCES "public"."turns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_deleted_by_work_id_works_id_fk" FOREIGN KEY ("deleted_by_work_id") REFERENCES "public"."works"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_spawn_root_same_project_fk" FOREIGN KEY ("project_id","root_thread_id") REFERENCES "public"."threads"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turn_blocks" ADD CONSTRAINT "turn_blocks_turn_id_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turn_blocks" ADD CONSTRAINT "turn_blocks_model_response_id_model_responses_id_fk" FOREIGN KEY ("model_response_id") REFERENCES "public"."model_responses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_reply_undo_command_id_commands_id_fk" FOREIGN KEY ("reply_undo_command_id") REFERENCES "public"."commands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_prompt_bake_id_prompt_bakes_id_fk" FOREIGN KEY ("prompt_bake_id") REFERENCES "public"."prompt_bakes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_forgotten_by_fk" FOREIGN KEY ("thread_id","forgotten_by_turn_id") REFERENCES "public"."turns"("thread_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_turn_admissions" ADD CONSTRAINT "user_turn_admissions_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_lots" ADD CONSTRAINT "credit_lots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_refunds" ADD CONSTRAINT "credit_refunds_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transactions" ADD CONSTRAINT "credit_transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transactions" ADD CONSTRAINT "credit_transactions_lot_id_credit_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."credit_lots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ended_stripe_subscriptions" ADD CONSTRAINT "ended_stripe_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_block_rooms" ADD CONSTRAINT "document_block_rooms_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_blocks" ADD CONSTRAINT "document_blocks_room_id_document_block_rooms_room_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."document_block_rooms"("room_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_notices" ADD CONSTRAINT "pending_notices_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tree_lists" ADD CONSTRAINT "tree_lists_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tree_lists" ADD CONSTRAINT "tree_lists_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tree_lists" ADD CONSTRAINT "tree_lists_work_id_works_id_fk" FOREIGN KEY ("work_id") REFERENCES "public"."works"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_links" ADD CONSTRAINT "document_links_source_document_id_documents_id_fk" FOREIGN KEY ("source_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_originals" ADD CONSTRAINT "document_originals_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_originals" ADD CONSTRAINT "document_originals_original_document_id_documents_id_fk" FOREIGN KEY ("original_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_previous_locations" ADD CONSTRAINT "document_previous_locations_list_id_tree_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."tree_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_previous_locations" ADD CONSTRAINT "document_previous_locations_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_successions" ADD CONSTRAINT "document_successions_old_document_id_documents_id_fk" FOREIGN KEY ("old_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_successions" ADD CONSTRAINT "document_successions_new_document_id_documents_id_fk" FOREIGN KEY ("new_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_ahead_refs" ADD CONSTRAINT "link_ahead_refs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_ahead_refs" ADD CONSTRAINT "link_ahead_refs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_ahead_refs" ADD CONSTRAINT "link_ahead_refs_work_id_works_id_fk" FOREIGN KEY ("work_id") REFERENCES "public"."works"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_ahead_refs" ADD CONSTRAINT "link_ahead_refs_settled_document_id_documents_id_fk" FOREIGN KEY ("settled_document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_mounts" ADD CONSTRAINT "space_mounts_node_id_tree_node_ids_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."tree_node_ids"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_mounts" ADD CONSTRAINT "space_mounts_space_id_projects_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_mounts" ADD CONSTRAINT "space_mounts_target_space_id_projects_id_fk" FOREIGN KEY ("target_space_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_mounts" ADD CONSTRAINT "space_mounts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_intakes" ADD CONSTRAINT "upload_intakes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_intakes" ADD CONSTRAINT "upload_intakes_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "works" ADD CONSTRAINT "works_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "works" ADD CONSTRAINT "works_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_edit_parts" ADD CONSTRAINT "document_edit_parts_edit_id_document_edits_id_fk" FOREIGN KEY ("edit_id") REFERENCES "public"."document_edits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_edits" ADD CONSTRAINT "document_edits_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_edits" ADD CONSTRAINT "document_edits_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_edits" ADD CONSTRAINT "document_edits_turn_id_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."turns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_edits" ADD CONSTRAINT "document_edits_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tree_edit_receipt_nodes" ADD CONSTRAINT "tree_edit_receipt_nodes_receipt_id_tree_edit_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."tree_edit_receipts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tree_edit_receipt_nodes" ADD CONSTRAINT "tree_edit_receipt_nodes_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tree_edit_receipts" ADD CONSTRAINT "tree_edit_receipts_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tree_edit_receipts" ADD CONSTRAINT "tree_edit_receipts_turn_id_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."turns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_work_same_project_fk" FOREIGN KEY ("project_id","work_id") REFERENCES "public"."works"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_entries" ADD CONSTRAINT "import_entries_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imports" ADD CONSTRAINT "imports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_forks" ADD CONSTRAINT "document_forks_draft_id_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_forks" ADD CONSTRAINT "document_forks_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connected_apps" ADD CONSTRAINT "connected_apps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_calls" ADD CONSTRAINT "mcp_calls_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_connection_tokens" ADD CONSTRAINT "mcp_connection_tokens_connection_id_mcp_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mcp_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_connection_tokens" ADD CONSTRAINT "mcp_connection_tokens_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_current_pin_id_mcp_pins_id_fk" FOREIGN KEY ("current_pin_id") REFERENCES "public"."mcp_pins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_pins" ADD CONSTRAINT "mcp_pins_connection_id_mcp_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mcp_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observation_frontiers" ADD CONSTRAINT "observation_frontiers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_shown_links" ADD CONSTRAINT "thread_shown_links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_shown_links" ADD CONSTRAINT "thread_shown_links_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "output_comments" ADD CONSTRAINT "output_comments_output_target_id_output_targets_id_fk" FOREIGN KEY ("output_target_id") REFERENCES "public"."output_targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "output_comments" ADD CONSTRAINT "output_comments_snapshot_id_space_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."space_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "output_comments" ADD CONSTRAINT "output_comments_parent_id_output_comments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."output_comments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "output_comments" ADD CONSTRAINT "output_comments_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "output_targets" ADD CONSTRAINT "output_targets_space_id_projects_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "output_targets" ADD CONSTRAINT "output_targets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "output_tokens" ADD CONSTRAINT "output_tokens_output_target_id_output_targets_id_fk" FOREIGN KEY ("output_target_id") REFERENCES "public"."output_targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "output_tokens" ADD CONSTRAINT "output_tokens_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "play_sessions" ADD CONSTRAINT "play_sessions_output_target_id_output_targets_id_fk" FOREIGN KEY ("output_target_id") REFERENCES "public"."output_targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "play_sessions" ADD CONSTRAINT "play_sessions_snapshot_id_space_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."space_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "play_sessions" ADD CONSTRAINT "play_sessions_player_user_id_users_id_fk" FOREIGN KEY ("player_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_snapshot_items" ADD CONSTRAINT "space_snapshot_items_snapshot_id_space_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."space_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_snapshots" ADD CONSTRAINT "space_snapshots_space_id_projects_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_snapshots" ADD CONSTRAINT "space_snapshots_output_target_id_output_targets_id_fk" FOREIGN KEY ("output_target_id") REFERENCES "public"."output_targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_snapshots" ADD CONSTRAINT "space_snapshots_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_credentials" ADD CONSTRAINT "provider_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_routing" ADD CONSTRAINT "provider_routing_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_recent_documents" ADD CONSTRAINT "user_recent_documents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_recent_documents" ADD CONSTRAINT "user_recent_documents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_results" ADD CONSTRAINT "project_results_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_results" ADD CONSTRAINT "project_results_root_thread_id_threads_id_fk" FOREIGN KEY ("root_thread_id") REFERENCES "public"."threads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_results" ADD CONSTRAINT "project_results_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_results" ADD CONSTRAINT "project_results_turn_id_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."turns"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_results" ADD CONSTRAINT "project_results_deleted_by_work_id_works_id_fk" FOREIGN KEY ("deleted_by_work_id") REFERENCES "public"."works"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_invites" ADD CONSTRAINT "space_invites_space_id_projects_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_invites" ADD CONSTRAINT "space_invites_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_invites" ADD CONSTRAINT "space_invites_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_members" ADD CONSTRAINT "space_members_space_id_projects_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_members" ADD CONSTRAINT "space_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_members" ADD CONSTRAINT "space_members_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asks" ADD CONSTRAINT "asks_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asks" ADD CONSTRAINT "asks_asking_turn_fk" FOREIGN KEY ("thread_id","asking_turn_id") REFERENCES "public"."turns"("thread_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_tree_nodes" ADD CONSTRAINT "draft_tree_nodes_draft_id_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_tree_nodes" ADD CONSTRAINT "draft_tree_nodes_claimed_by_list" FOREIGN KEY ("id","list_id") REFERENCES "public"."tree_node_ids"("id","list_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tree_node_ids" ADD CONSTRAINT "tree_node_ids_list_id_tree_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."tree_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tree_nodes" ADD CONSTRAINT "tree_nodes_claimed_by_list" FOREIGN KEY ("id","list_id") REFERENCES "public"."tree_node_ids"("id","list_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tree_nodes" ADD CONSTRAINT "tree_nodes_parent_in_list" FOREIGN KEY ("parent_id","list_id") REFERENCES "public"."tree_nodes"("id","list_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_definition_revisions_package_slug_grammar" ON "agent_definition_revisions" USING btree ("package_revision_id","slug","grammar_version");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_package_revisions_coordinate_digest" ON "agent_package_revisions" USING btree ("coordinate","content_digest");--> statement-breakpoint
CREATE INDEX "agent_package_saves_user_folder_seq" ON "agent_package_saves" USING btree ("user_id","folder","seq" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_package_saves_project_folder_seq" ON "agent_package_saves" USING btree ("project_id","folder","seq" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_package_saves_package_revision" ON "agent_package_saves" USING btree ("package_revision_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_journal_thread_seq_unique" ON "event_journal" USING btree ("thread_id","seq");--> statement-breakpoint
CREATE INDEX "event_journal_turn_id" ON "event_journal" USING btree ("turn_id") WHERE "event_journal"."turn_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "model_responses_turn_sequence" ON "model_responses" USING btree ("turn_id","sequence");--> statement-breakpoint
CREATE INDEX "prompt_bakes_owner_created" ON "prompt_bakes" USING btree ("owner_thread_id","created_at");--> statement-breakpoint
CREATE INDEX "thread_documents_document_idx" ON "thread_documents" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "thread_execution_reports_pending" ON "thread_execution_reports" USING btree ("execution_turn_id") WHERE "thread_execution_reports"."publication" = 'pending';--> statement-breakpoint
CREATE INDEX "thread_inbox_messages_handed_back" ON "thread_inbox_messages" USING btree ("thread_id") WHERE "thread_inbox_messages"."handed_back_by" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "thread_inbox_messages_pending" ON "thread_inbox_messages" USING btree ("thread_id","seq") WHERE "thread_inbox_messages"."delivered_at" IS NULL;--> statement-breakpoint
CREATE INDEX "thread_run_leases_expiry" ON "thread_run_leases" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "thread_works_work_idx" ON "thread_works" USING btree ("work_id");--> statement-breakpoint
CREATE UNIQUE INDEX "thread_works_primary_unique" ON "thread_works" USING btree ("thread_id") WHERE "thread_works"."is_primary" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "threads_project_ref" ON "threads" USING btree ("project_id","ref") WHERE "threads"."ref" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "threads_project_updated_active" ON "threads" USING btree ("project_id","updated_at" DESC NULLS LAST) WHERE "threads"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "threads_project_activity_primary_active" ON "threads" USING btree ("project_id","last_activity_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "threads"."kind" = 'primary' AND "threads"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "threads_created_by_active" ON "threads" USING btree ("created_by_user_id") WHERE "threads"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "threads_parent_created_active" ON "threads" USING btree ("parent_thread_id","created_at" DESC NULLS LAST) WHERE "threads"."parent_thread_id" IS NOT NULL AND "threads"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "threads_lineage_derivations" ON "threads" USING btree ("root_thread_id") WHERE "threads"."origin_type" IN ('fork', 'handoff');--> statement-breakpoint
CREATE INDEX "threads_draft" ON "threads" USING btree ("draft_id") WHERE "threads"."draft_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "threads_deleted_by_work_idx" ON "threads" USING btree ("deleted_by_work_id") WHERE "threads"."deleted_by_work_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "threads_mcp_changelog_active" ON "threads" USING btree ("created_by_user_id","project_id") WHERE "threads"."deleted_at" IS NULL AND "threads"."metadata" ? 'mcpChangeLog';--> statement-breakpoint
CREATE UNIQUE INDEX "turn_blocks_turn_sequence" ON "turn_blocks" USING btree ("turn_id","sequence");--> statement-breakpoint
CREATE INDEX "turn_blocks_turn_type" ON "turn_blocks" USING btree ("turn_id","block_type");--> statement-breakpoint
CREATE UNIQUE INDEX "turns_thread_position_unique" ON "turns" USING btree ("thread_id","position");--> statement-breakpoint
CREATE INDEX "turns_epoch_boundaries" ON "turns" USING btree ("thread_id","position") WHERE "turns"."prompt_bake_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "turns_unsettled" ON "turns" USING btree ("thread_id","position") WHERE "turns"."status" IN ('pending','streaming','awaiting_answer');--> statement-breakpoint
CREATE INDEX "turns_execution" ON "turns" USING btree ("thread_id","execution_id") WHERE "turns"."execution_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "turns_parent_position" ON "turns" USING btree ("parent_turn_id","position" DESC NULLS LAST) WHERE "turns"."parent_turn_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "turns_pending_placeholders" ON "turns" USING btree ("id") WHERE "turns"."status" = 'pending' AND "turns"."role" IN ('compaction');--> statement-breakpoint
CREATE INDEX "turns_thread_roots" ON "turns" USING btree ("thread_id","position") WHERE "turns"."parent_turn_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_lots_stripe_grant" ON "credit_lots" USING btree ("stripe_grant_id") WHERE "credit_lots"."stripe_grant_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_lots_free_tier_grant" ON "credit_lots" USING btree ("user_id","grant_reason") WHERE "credit_lots"."source_type" = 'grant' AND "credit_lots"."grant_reason" LIKE 'free_tier_%';--> statement-breakpoint
CREATE UNIQUE INDEX "credit_lots_subscription_reason" ON "credit_lots" USING btree ("user_id","grant_reason") WHERE "credit_lots"."source_type" = 'subscription' AND "credit_lots"."grant_reason" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "credit_lots_stripe_subscription" ON "credit_lots" USING btree ("user_id","stripe_subscription_id");--> statement-breakpoint
CREATE INDEX "credit_lots_fifo_spend" ON "credit_lots" USING btree ("user_id","expires_at","created_at","id") WHERE "credit_lots"."remaining_millicredits" > 0;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_lots_debt_user" ON "credit_lots" USING btree ("user_id") WHERE "credit_lots"."source_type" = 'debt';--> statement-breakpoint
CREATE INDEX "credit_refunds_stripe_grant" ON "credit_refunds" USING btree ("user_id","stripe_grant_id");--> statement-breakpoint
CREATE INDEX "credit_transactions_user_created" ON "credit_transactions" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "credit_transactions_consumption_group" ON "credit_transactions" USING btree ("consumption_group_id") WHERE "credit_transactions"."consumption_group_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "commands_thread" ON "commands" USING btree ("thread_id") WHERE "commands"."thread_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "document_block_rooms_document" ON "document_block_rooms" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "pending_notices_thread" ON "pending_notices" USING btree ("thread_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "tree_lists_project" ON "tree_lists" USING btree ("project_id") WHERE "tree_lists"."project_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "tree_lists_user" ON "tree_lists" USING btree ("user_id") WHERE "tree_lists"."user_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "tree_lists_work" ON "tree_lists" USING btree ("work_id") WHERE "tree_lists"."work_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "tree_lists_lineage" ON "tree_lists" USING btree ("root_thread_id") WHERE "tree_lists"."root_thread_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "document_links_target_document" ON "document_links" USING btree ("target_document_id") WHERE "document_links"."target_document_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "document_links_ahead" ON "document_links" USING btree ("ahead_id") WHERE "document_links"."ahead_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "document_originals_original_document_id" ON "document_originals" USING btree ("original_document_id");--> statement-breakpoint
CREATE INDEX "document_previous_locations_path" ON "document_previous_locations" USING hash ("path");--> statement-breakpoint
CREATE INDEX "document_previous_locations_list" ON "document_previous_locations" USING btree ("list_id");--> statement-breakpoint
CREATE INDEX "document_previous_locations_document" ON "document_previous_locations" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "document_successions_new" ON "document_successions" USING btree ("new_document_id");--> statement-breakpoint
CREATE INDEX "documents_project" ON "documents" USING btree ("project_id") WHERE "documents"."project_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "documents_user" ON "documents" USING btree ("user_id") WHERE "documents"."user_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "documents_in_no_view" ON "documents" USING btree ("in_no_view_since") WHERE "documents"."in_no_view_since" IS NOT NULL AND "documents"."content_purged_at" IS NULL;--> statement-breakpoint
CREATE INDEX "link_ahead_refs_owner_unsettled" ON "link_ahead_refs" USING btree ("project_id","user_id","mount","work_id","root_thread_id","chat_thread_id") WHERE "link_ahead_refs"."settled_document_id" IS NULL;--> statement-breakpoint
CREATE INDEX "link_ahead_refs_settled_document" ON "link_ahead_refs" USING btree ("settled_document_id") WHERE "link_ahead_refs"."settled_document_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "link_ahead_refs_project_idx" ON "link_ahead_refs" USING btree ("project_id") WHERE "link_ahead_refs"."project_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "link_ahead_refs_user_idx" ON "link_ahead_refs" USING btree ("user_id") WHERE "link_ahead_refs"."user_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "link_ahead_refs_work_idx" ON "link_ahead_refs" USING btree ("work_id") WHERE "link_ahead_refs"."work_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "projects_user_personal" ON "projects" USING btree ("user_id") WHERE "projects"."is_personal" = true AND "projects"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "projects_user_last_activity_active" ON "projects" USING btree ("user_id","last_activity_at" DESC NULLS LAST) WHERE "projects"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "space_mounts_space" ON "space_mounts" USING btree ("space_id");--> statement-breakpoint
CREATE INDEX "space_mounts_target_space" ON "space_mounts" USING btree ("target_space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "upload_intakes_chat_path" ON "upload_intakes" USING btree ("project_id","owner_thread_id","final_path") WHERE "upload_intakes"."owner_thread_id" IS NOT NULL AND "upload_intakes"."state" = 'finalized';--> statement-breakpoint
CREATE INDEX "upload_intakes_open_updated" ON "upload_intakes" USING btree ("updated_at") WHERE "upload_intakes"."state" IN ('reserved', 'object_stored');--> statement-breakpoint
CREATE INDEX "works_project_updated_active" ON "works" USING btree ("project_id","updated_at" DESC NULLS LAST) WHERE "works"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "works_project_handle" ON "works" USING btree ("project_id","handle") WHERE "works"."handle" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "works_project_no_work_active" ON "works" USING btree ("project_id") WHERE "works"."is_no_work" = true AND "works"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "document_edit_parts_edit_ordinal" ON "document_edit_parts" USING btree ("edit_id","ordinal");--> statement-breakpoint
CREATE INDEX "document_edits_document_idx" ON "document_edits" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "document_edits_thread_idx" ON "document_edits" USING btree ("thread_id") WHERE "document_edits"."thread_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "document_edits_turn_idx" ON "document_edits" USING btree ("turn_id") WHERE "document_edits"."turn_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "document_edits_command_idx" ON "document_edits" USING btree ("command_id") WHERE "document_edits"."command_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tree_edit_receipt_nodes_node_idx" ON "tree_edit_receipt_nodes" USING btree ("thread_id","node_id","w_id");--> statement-breakpoint
CREATE INDEX "tree_edit_receipts_thread_idx" ON "tree_edit_receipts" USING btree ("thread_id","shown_at");--> statement-breakpoint
CREATE INDEX "tree_edit_receipts_turn_idx" ON "tree_edit_receipts" USING btree ("turn_id") WHERE "tree_edit_receipts"."turn_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tree_edit_receipts_command_idx" ON "tree_edit_receipts" USING btree ("command_id") WHERE "tree_edit_receipts"."command_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tree_edit_receipts_reverses_idx" ON "tree_edit_receipts" USING btree ("reverses") WHERE "tree_edit_receipts"."reverses" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "drafts_project" ON "drafts" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "drafts_work" ON "drafts" USING btree ("work_id") WHERE "drafts"."work_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "drafts_work_default" ON "drafts" USING btree ("work_id") WHERE "drafts"."is_default";--> statement-breakpoint
CREATE INDEX "import_entries_import_order" ON "import_entries" USING btree ("import_id","ordinal");--> statement-breakpoint
CREATE INDEX "import_entries_import_state" ON "import_entries" USING btree ("import_id","state");--> statement-breakpoint
CREATE INDEX "imports_project_created" ON "imports" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "imports_user_open" ON "imports" USING btree ("user_id") WHERE "imports"."acknowledged_at" IS NULL;--> statement-breakpoint
CREATE INDEX "imports_organize_claim" ON "imports" USING btree ("state","lease_until") WHERE "imports"."state" IN ('organizing', 'finishing');--> statement-breakpoint
CREATE INDEX "imports_upload_expiry" ON "imports" USING btree ("last_activity_at") WHERE "imports"."state" = 'uploading';--> statement-breakpoint
CREATE INDEX "document_forks_document" ON "document_forks" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connected_apps_user_client" ON "connected_apps" USING btree ("user_id","client_id");--> statement-breakpoint
CREATE INDEX "mcp_calls_thread_turn" ON "mcp_calls" USING btree ("thread_id","turn_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_connections_account_name" ON "mcp_connections" USING btree ("account_id","name") WHERE "mcp_connections"."project_id" IS NULL AND "mcp_connections"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_connections_project_name" ON "mcp_connections" USING btree ("project_id","name") WHERE "mcp_connections"."project_id" IS NOT NULL AND "mcp_connections"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "mcp_connections_account" ON "mcp_connections" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "mcp_pins_connection_created" ON "mcp_pins" USING btree ("connection_id","created_at");--> statement-breakpoint
CREATE INDEX "observation_frontiers_room_latest" ON "observation_frontiers" USING btree ("room_key","recorded_seq" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "observation_frontiers_thread" ON "observation_frontiers" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "observation_frontiers_project" ON "observation_frontiers" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "thread_shown_links_project" ON "thread_shown_links" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "thread_shown_links_document_idx" ON "thread_shown_links" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "output_comments_target_created" ON "output_comments" USING btree ("output_target_id","created_at");--> statement-breakpoint
CREATE INDEX "output_comments_snapshot_created" ON "output_comments" USING btree ("snapshot_id","created_at");--> statement-breakpoint
CREATE INDEX "output_targets_space" ON "output_targets" USING btree ("space_id");--> statement-breakpoint
CREATE INDEX "output_targets_published_snapshot" ON "output_targets" USING btree ("published_snapshot_id") WHERE "output_targets"."published_snapshot_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "output_targets_active_slug" ON "output_targets" USING btree ("slug") WHERE "output_targets"."slug" IS NOT NULL AND "output_targets"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "output_tokens_target" ON "output_tokens" USING btree ("output_target_id");--> statement-breakpoint
CREATE INDEX "play_sessions_target" ON "play_sessions" USING btree ("output_target_id");--> statement-breakpoint
CREATE INDEX "play_sessions_snapshot" ON "play_sessions" USING btree ("snapshot_id");--> statement-breakpoint
CREATE INDEX "play_sessions_player" ON "play_sessions" USING btree ("player_user_id") WHERE "play_sessions"."player_user_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "space_snapshot_items_order" ON "space_snapshot_items" USING btree ("snapshot_id","order_index");--> statement-breakpoint
CREATE INDEX "space_snapshots_space" ON "space_snapshots" USING btree ("space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_credentials_user_provider_kind" ON "provider_credentials" USING btree ("user_id","provider","kind");--> statement-breakpoint
CREATE INDEX "user_recent_documents_user_opened_idx" ON "user_recent_documents" USING btree ("user_id","opened_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "user_recent_documents_document_idx" ON "user_recent_documents" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "project_results_project_created_idx" ON "project_results" USING btree ("project_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "project_results_root_thread_idx" ON "project_results" USING btree ("root_thread_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "project_results_deleted_by_work_idx" ON "project_results" USING btree ("deleted_by_work_id") WHERE "project_results"."deleted_by_work_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "space_invites_space_idx" ON "space_invites" USING btree ("space_id");--> statement-breakpoint
CREATE INDEX "space_members_user_idx" ON "space_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "space_members_owner_unique" ON "space_members" USING btree ("space_id") WHERE "space_members"."role" = 'owner';--> statement-breakpoint
CREATE INDEX "asks_thread_created" ON "asks" USING btree ("thread_id","created_at","id");--> statement-breakpoint
CREATE INDEX "asks_held_by_thread" ON "asks" USING btree ("thread_id") WHERE "asks"."status" IN ('pending', 'open') OR "asks"."continuation" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "asks_one_live_per_thread" ON "asks" USING btree ("thread_id") WHERE "asks"."status" IN ('pending', 'open');--> statement-breakpoint
CREATE INDEX "draft_tree_nodes_list" ON "draft_tree_nodes" USING btree ("list_id","draft_id");--> statement-breakpoint
CREATE INDEX "draft_tree_nodes_id_list" ON "draft_tree_nodes" USING btree ("id","list_id");--> statement-breakpoint
CREATE INDEX "draft_tree_nodes_comments_and_notes" ON "draft_tree_nodes" USING btree ("draft_id","list_id","id") WHERE "draft_tree_nodes"."kind" = 'document' AND "draft_tree_nodes"."kind_in_tree" IN ('comment', 'note') AND NOT "draft_tree_nodes"."deleted";--> statement-breakpoint
CREATE INDEX "draft_tree_nodes_walk" ON "draft_tree_nodes" USING btree ("draft_id","list_id","parent_id","segment");--> statement-breakpoint
CREATE INDEX "tree_node_ids_list" ON "tree_node_ids" USING btree ("list_id");--> statement-breakpoint
CREATE INDEX "tree_nodes_walk" ON "tree_nodes" USING btree ("list_id","parent_id","segment");--> statement-breakpoint
CREATE INDEX "tree_nodes_by_name" ON "tree_nodes" USING btree ("name","list_id");--> statement-breakpoint
CREATE INDEX "tree_nodes_by_stem" ON "tree_nodes" USING btree ("stem","list_id");--> statement-breakpoint
CREATE INDEX "tree_nodes_comments_and_notes" ON "tree_nodes" USING btree ("list_id","id") WHERE "tree_nodes"."kind" = 'document' AND "tree_nodes"."kind_in_tree" IN ('comment', 'note') AND "tree_nodes"."trash_record" IS NULL;--> statement-breakpoint
CREATE INDEX "tree_nodes_trashed" ON "tree_nodes" USING btree ("trashed_at") WHERE "tree_nodes"."trashed_at" IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION consume_credit_lots_fifo(
  p_user_id UUID,
  p_amount BIGINT,
  p_consumption_group_id UUID,
  p_usage_event_id TEXT,
  p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  remaining_balance BIGINT,
  went_negative BOOLEAN,
  consumption_group_id UUID
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_amount_left BIGINT;
  v_lot RECORD;
  v_debit BIGINT;
  v_went_negative BOOLEAN := false;
  v_balance BIGINT;
  v_debt_lot_id UUID;
  v_consumption_group_id UUID;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'p_amount must be a positive bigint';
  END IF;

  IF p_usage_event_id IS NULL OR btrim(p_usage_event_id) = '' THEN
    RAISE EXCEPTION 'p_usage_event_id is required for idempotent consumption';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('credit_fifo'),
    hashtext(p_user_id::text)
  );

  -- Replay idempotency is scoped per (user_id, usage_event_id) to match the
  -- per-user advisory lock above and the CreditLedger port contract. A single
  -- debit may write several consumption rows (one per consumed lot) sharing this
  -- usage_event_id, so this is an existence fence, NOT a unique index.
  IF EXISTS (
    SELECT 1
    FROM credit_transactions
    WHERE user_id = p_user_id
      AND usage_event_id = p_usage_event_id
      AND transaction_type = 'consumption'
  ) THEN
    SELECT ct.consumption_group_id
    INTO v_consumption_group_id
    FROM credit_transactions ct
    WHERE ct.user_id = p_user_id
      AND ct.usage_event_id = p_usage_event_id
      AND ct.transaction_type = 'consumption'
    LIMIT 1;

    SELECT COALESCE(SUM(remaining_millicredits), 0)
    INTO v_balance
    FROM credit_lots
    WHERE user_id = p_user_id
      AND (expires_at IS NULL OR expires_at > NOW() OR source_type = 'debt');

    RETURN QUERY SELECT
      COALESCE(v_balance, 0),
      COALESCE(v_balance, 0) < 0,
      v_consumption_group_id;
    RETURN;
  END IF;

  v_amount_left := p_amount;

  FOR v_lot IN
    SELECT id, remaining_millicredits
    FROM credit_lots
    WHERE user_id = p_user_id
      AND remaining_millicredits > 0
      AND source_type != 'debt'
      AND (expires_at IS NULL OR expires_at > NOW())
    ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
    FOR UPDATE
  LOOP
    v_debit := LEAST(v_lot.remaining_millicredits, v_amount_left);

    UPDATE credit_lots
    SET remaining_millicredits = remaining_millicredits - v_debit
    WHERE id = v_lot.id;

    INSERT INTO credit_transactions (
      user_id,
      transaction_type,
      amount_millicredits,
      lot_id,
      consumption_group_id,
      usage_event_id,
      metadata
    ) VALUES (
      p_user_id,
      'consumption',
      -v_debit,
      v_lot.id,
      p_consumption_group_id,
      p_usage_event_id,
      p_metadata
    );

    v_amount_left := v_amount_left - v_debit;
    EXIT WHEN v_amount_left <= 0;
  END LOOP;

  IF v_amount_left > 0 THEN
    v_went_negative := true;

    SELECT id INTO v_debt_lot_id
    FROM credit_lots
    WHERE user_id = p_user_id
      AND source_type = 'debt'
    FOR UPDATE;

    IF v_debt_lot_id IS NULL THEN
      INSERT INTO credit_lots (
        user_id,
        source_type,
        original_amount_millicredits,
        remaining_millicredits,
        metadata
      ) VALUES (
        p_user_id,
        'debt',
        v_amount_left,
        -v_amount_left,
        jsonb_build_object('auto_created', true)
      )
      RETURNING id INTO v_debt_lot_id;
    ELSE
      UPDATE credit_lots
      SET
        original_amount_millicredits = original_amount_millicredits + v_amount_left,
        remaining_millicredits = remaining_millicredits - v_amount_left
      WHERE id = v_debt_lot_id;
    END IF;

    INSERT INTO credit_transactions (
      user_id,
      transaction_type,
      amount_millicredits,
      lot_id,
      consumption_group_id,
      usage_event_id,
      metadata
    ) VALUES (
      p_user_id,
      'consumption',
      -v_amount_left,
      v_debt_lot_id,
      p_consumption_group_id,
      p_usage_event_id,
      p_metadata
    );
  END IF;

  SELECT COALESCE(SUM(remaining_millicredits), 0)
  INTO v_balance
  FROM credit_lots
  WHERE user_id = p_user_id
    AND (expires_at IS NULL OR expires_at > NOW() OR source_type = 'debt');

  RETURN QUERY SELECT
    COALESCE(v_balance, 0),
    COALESCE(v_balance, 0) < 0,
    p_consumption_group_id;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_mcp_pin_insert_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1
    AND NOT EXISTS (SELECT 1 FROM mcp_connections WHERE id = OLD.connection_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'MCP pins are insert-only'
    USING ERRCODE = '23514', CONSTRAINT = 'mcp_pins_insert_only';
END;
$$;

CREATE FUNCTION public.enforce_prompt_bake_insert_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1
    AND NOT EXISTS (SELECT 1 FROM threads WHERE id = OLD.owner_thread_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Prompt bakes are insert-only'
    USING ERRCODE = '23514', CONSTRAINT = 'prompt_bakes_insert_only';
END;
$$;

CREATE FUNCTION public.enforce_prompt_bake_write_once() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  old_value jsonb;
  new_value jsonb;
BEGIN
  old_value := to_jsonb(OLD) -> TG_ARGV[0];
  new_value := to_jsonb(NEW) -> TG_ARGV[0];
  IF old_value IS DISTINCT FROM 'null'::jsonb AND new_value IS DISTINCT FROM old_value THEN
    RAISE EXCEPTION 'Prompt bake pointer is write-once'
      USING ERRCODE = '23514', CONSTRAINT = TG_ARGV[1];
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.enforce_turn_position_write_once() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.position IS DISTINCT FROM OLD.position THEN
    RAISE EXCEPTION 'Turn position is write-once'
      USING ERRCODE = '23514', CONSTRAINT = 'turns_position_write_once';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.recompute_thread_chat_activity(p_thread_id uuid, p_preserve_activity boolean DEFAULT false) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- Lock first, then recompute in a separate statement: under READ COMMITTED a
  -- single UPDATE that waits on a concurrent writer re-checks the thread row
  -- but keeps its pre-wait snapshot of turns, so it could write a stale head.
  -- NO KEY UPDATE stays compatible with the FK KEY SHARE a Work-notice
  -- insert takes on this same thread row (thread-work-lock.ts's lock mode).
  PERFORM 1 FROM threads WHERE id = p_thread_id FOR NO KEY UPDATE;
  -- Canonical visible-conversational-head predicate:
  -- a subagent_update system turn and an inbox_message or Work-context user turn
  -- never anchor the head; every other assistant/user turn does, and a system
  -- turn otherwise needs a custom block.
  UPDATE threads t SET (conversational_leaf_turn_id, last_activity_at) = (
    SELECT conversational_head.turn_id,
      CASE WHEN p_preserve_activity
        THEN GREATEST(t.last_activity_at, COALESCE(conversational_head.activity_at, t.created_at))
        ELSE COALESCE(conversational_head.activity_at, t.created_at)
      END
    FROM (SELECT 1) AS anchor
    LEFT JOIN LATERAL (
      WITH RECURSIVE lineage AS (
        SELECT tr.id, tr.thread_id, tr.parent_turn_id, tr.role, tr.origin, tr.metadata,
          tr.created_at, tr.completed_at, tr.forgotten_by_turn_id, 0 AS depth
        FROM turns tr WHERE tr.id = t.active_leaf_turn_id
        UNION ALL
        SELECT parent.id, parent.thread_id, parent.parent_turn_id, parent.role, parent.origin,
          parent.metadata, parent.created_at, parent.completed_at, parent.forgotten_by_turn_id,
          l.depth + 1
        FROM lineage l JOIN turns parent ON parent.id = l.parent_turn_id
        -- Every assistant is visible; this also caps malformed/cyclic lineage.
        -- A forgotten assistant is walked through, not stopped at: it may be forgotten on this path.
        WHERE (l.role <> 'assistant' OR l.forgotten_by_turn_id IS NOT NULL) AND l.depth < 10000
      ),
      live_lineage AS (
        SELECT l.*
        FROM lineage l
        WHERE NOT EXISTS (
          -- A handed-back writer message left the chat: it never anchors the head or closes a failed attempt.
          SELECT 1 FROM thread_inbox_messages handed_back
          WHERE handed_back.id = l.id AND handed_back.handed_back_by IS NOT NULL
        )
      )
      SELECT l.id AS turn_id, COALESCE(l.completed_at, l.created_at) AS activity_at
      FROM live_lineage l
      WHERE NOT (
        l.forgotten_by_turn_id IS NOT NULL AND (
          l.forgotten_by_turn_id = l.id
          OR EXISTS (
            SELECT 1 FROM live_lineage x WHERE x.id = l.forgotten_by_turn_id
          )
          OR EXISTS (
            SELECT 1 FROM live_lineage x
            WHERE x.thread_id = l.thread_id
              AND x.depth < l.depth
              AND (
                x.role = 'compaction'
                OR (
                  COALESCE(x.metadata->>'kind', '') NOT IN ('system_update', 'derivation_seed', 'subagent_update')
                  AND (
                    (x.role = 'user' AND (x.origin = 'writer' OR (x.origin = 'system' AND COALESCE(x.metadata->>'kind', '') = 'inbox_message')))
                    OR (x.role = 'assistant' AND x.origin = 'assistant')
                  )
                )
              )
          )
        )
      ) AND (
        l.role = 'assistant'
        OR (l.role = 'user' AND NOT (
          COALESCE(l.metadata->>'kind', '') = 'inbox_message'
          OR (
            COALESCE(l.metadata->>'kind', '') = 'system_update'
            AND COALESCE(l.metadata->>'section', '') = 'work_context'
          )
        ))
        OR (
          l.role = 'system'
          AND COALESCE(l.metadata->>'kind', '') <> 'subagent_update'
          AND EXISTS (
            SELECT 1 FROM turn_blocks visible_custom_block
            WHERE visible_custom_block.turn_id = l.id
              AND visible_custom_block.block_type = 'custom'
          )
        )
      )
      ORDER BY l.depth LIMIT 1
    ) AS conversational_head ON true
  )
  WHERE t.id = p_thread_id;
END;
$$;

CREATE FUNCTION public.recompute_thread_chat_activity_from_block_insert() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_thread_id uuid;
BEGIN
  SELECT thread_id INTO v_thread_id FROM turns WHERE id = NEW.turn_id;
  IF v_thread_id IS NOT NULL THEN
    PERFORM recompute_thread_chat_activity(v_thread_id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.recompute_thread_chat_activity_from_block_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_new_thread_id uuid;
  v_old_thread_id uuid;
BEGIN
  SELECT thread_id INTO v_new_thread_id FROM turns WHERE id = NEW.turn_id;
  IF v_new_thread_id IS NOT NULL THEN
    PERFORM recompute_thread_chat_activity(v_new_thread_id);
  END IF;
  IF OLD.turn_id IS DISTINCT FROM NEW.turn_id THEN
    SELECT thread_id INTO v_old_thread_id FROM turns WHERE id = OLD.turn_id;
    IF v_old_thread_id IS NOT NULL AND v_old_thread_id IS DISTINCT FROM v_new_thread_id THEN
      PERFORM recompute_thread_chat_activity(v_old_thread_id);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.recompute_thread_chat_activity_from_forget() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM recompute_thread_chat_activity(NEW.thread_id);
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.recompute_thread_chat_activity_from_hand_back() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM recompute_thread_chat_activity(NEW.thread_id);
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.recompute_thread_chat_activity_from_thread() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM recompute_thread_chat_activity(NEW.id, true);
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.recompute_thread_chat_activity_from_turn() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM recompute_thread_chat_activity(NEW.thread_id);
  RETURN NULL;
END;
$$;

ALTER TABLE public.document_block_rooms SET (fillfactor = 90);

CREATE TRIGGER mcp_pins_insert_only BEFORE DELETE OR UPDATE ON public.mcp_pins FOR EACH ROW EXECUTE FUNCTION public.enforce_mcp_pin_insert_only();

CREATE TRIGGER prompt_bakes_insert_only BEFORE DELETE OR UPDATE ON public.prompt_bakes FOR EACH ROW EXECUTE FUNCTION public.enforce_prompt_bake_insert_only();

CREATE TRIGGER recompute_thread_chat_activity_on_active_leaf AFTER UPDATE OF active_leaf_turn_id ON public.threads FOR EACH ROW WHEN ((new.active_leaf_turn_id IS DISTINCT FROM old.active_leaf_turn_id)) EXECUTE FUNCTION public.recompute_thread_chat_activity_from_thread();

CREATE TRIGGER recompute_thread_chat_activity_on_block_insert AFTER INSERT ON public.turn_blocks FOR EACH ROW WHEN ((new.block_type = 'custom'::text)) EXECUTE FUNCTION public.recompute_thread_chat_activity_from_block_insert();

CREATE TRIGGER recompute_thread_chat_activity_on_block_update AFTER UPDATE OF block_type, turn_id ON public.turn_blocks FOR EACH ROW WHEN (((new.block_type = 'custom'::text) OR (old.block_type = 'custom'::text))) EXECUTE FUNCTION public.recompute_thread_chat_activity_from_block_update();

CREATE TRIGGER recompute_thread_chat_activity_on_forget AFTER UPDATE OF forgotten_by_turn_id ON public.turns FOR EACH ROW WHEN (((new.forgotten_by_turn_id IS NOT NULL) AND (old.forgotten_by_turn_id IS NULL))) EXECUTE FUNCTION public.recompute_thread_chat_activity_from_forget();

CREATE TRIGGER recompute_thread_chat_activity_on_hand_back AFTER UPDATE OF handed_back_by ON public.thread_inbox_messages FOR EACH ROW WHEN (((new.handed_back_by IS NOT NULL) AND (old.handed_back_by IS NULL))) EXECUTE FUNCTION public.recompute_thread_chat_activity_from_hand_back();

CREATE TRIGGER recompute_thread_chat_activity_on_turn AFTER INSERT OR UPDATE OF role, metadata, status, completed_at ON public.turns FOR EACH ROW EXECUTE FUNCTION public.recompute_thread_chat_activity_from_turn();

CREATE TRIGGER threads_initial_prompt_bake_write_once BEFORE UPDATE OF initial_prompt_bake_id ON public.threads FOR EACH ROW EXECUTE FUNCTION public.enforce_prompt_bake_write_once('initial_prompt_bake_id', 'threads_initial_prompt_bake_write_once');

CREATE TRIGGER turns_position_write_once BEFORE UPDATE OF "position" ON public.turns FOR EACH ROW EXECUTE FUNCTION public.enforce_turn_position_write_once();

CREATE TRIGGER turns_prompt_bake_write_once BEFORE UPDATE OF prompt_bake_id ON public.turns FOR EACH ROW EXECUTE FUNCTION public.enforce_prompt_bake_write_once('prompt_bake_id', 'turns_prompt_bake_write_once');

ALTER TABLE ONLY public.mcp_connections
    ALTER CONSTRAINT mcp_connections_current_pin_id_mcp_pins_id_fk DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.threads
    ALTER CONSTRAINT threads_initial_prompt_bake_id_prompt_bakes_id_fk DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.threads
    ALTER CONSTRAINT threads_origin_turn_id_turns_id_fk DEFERRABLE;

ALTER TABLE ONLY public.turns
    ALTER CONSTRAINT turns_prompt_bake_id_prompt_bakes_id_fk DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.tree_nodes
    ALTER CONSTRAINT tree_nodes_parent_in_list DEFERRABLE INITIALLY DEFERRED;

-- A Work's default draft can be inserted before the Work in one transaction, with the id the
-- client minted (`mint_work_default_draft`).
ALTER TABLE ONLY public.drafts
    ALTER CONSTRAINT drafts_work_same_project_fk DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION public.create_tree_list() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A project's or an account's tree list exists from the moment its owner does: the identity
  -- its rows (`tree_nodes`, `tree_node_ids`) hang from. The list itself is in `document_snapshots`.
  IF TG_TABLE_NAME = 'projects' THEN
    INSERT INTO tree_lists (id, project_id) VALUES (NEW.tree_list_id, NEW.id);
  ELSE
    INSERT INTO tree_lists (id, user_id) VALUES (NEW.tree_list_id, NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER projects_create_tree_list AFTER INSERT ON public.projects FOR EACH ROW EXECUTE FUNCTION public.create_tree_list();

CREATE TRIGGER users_create_tree_list AFTER INSERT ON public.users FOR EACH ROW EXECUTE FUNCTION public.create_tree_list();

CREATE FUNCTION public.delete_room_snapshots() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- `document_snapshots` is keyed by room name, with no foreign key: a room's rows go with
  -- what the room holds. A tree list's room is `tree:<tree_list_id>`.
  IF TG_TABLE_NAME = 'documents' THEN
    DELETE FROM document_snapshots WHERE room_key = 'live:' || OLD.id::text;
  ELSIF TG_TABLE_NAME = 'document_forks' THEN
    DELETE FROM document_snapshots WHERE room_key = 'fork:' || OLD.draft_id || ':' || OLD.document_id::text;
  ELSE
    DELETE FROM document_snapshots WHERE room_key = 'tree:' || OLD.id::text;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER documents_delete_room_snapshots AFTER DELETE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.delete_room_snapshots();

CREATE TRIGGER document_forks_delete_room_snapshots AFTER DELETE ON public.document_forks FOR EACH ROW EXECUTE FUNCTION public.delete_room_snapshots();

CREATE TRIGGER tree_lists_delete_room_snapshots AFTER DELETE ON public.tree_lists FOR EACH ROW EXECUTE FUNCTION public.delete_room_snapshots();

CREATE FUNCTION public.mint_named_draft() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  draft_project uuid;
BEGIN
  -- A root chat names the draft its lineage writes into (`threads_draft_on_root`). In a named Work
  -- the server names one of the Work's drafts; with No Work the chat names its source chat's draft
  -- or a new one, minted here with the chat. Several root chats may name one No Work draft. The
  -- client may send the id it minted, so it can type into the draft before the create returns.
  -- A retried create whose row exists conflicts or does nothing: it mints nothing.
  IF NEW.root_thread_id <> NEW.id OR EXISTS (SELECT 1 FROM threads WHERE id = NEW.id) THEN
    RETURN NEW;
  END IF;
  IF NEW.draft_id IS NULL THEN
    NEW.draft_id := (
      SELECT string_agg(substr('0123456789abcdefghijklmnopqrstuvwxyz', 1 + floor(random() * 36)::int, 1), '')
      FROM generate_series(1, 12)
    );
  END IF;
  INSERT INTO drafts (id, project_id, created_by)
    VALUES (NEW.draft_id, NEW.project_id, NEW.created_by_user_id)
    ON CONFLICT (id) DO NOTHING;
  SELECT project_id INTO draft_project FROM drafts WHERE id = NEW.draft_id;
  IF draft_project <> NEW.project_id THEN
    RAISE EXCEPTION 'draft % belongs to another project', NEW.draft_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER threads_mint_draft BEFORE INSERT ON public.threads FOR EACH ROW EXECUTE FUNCTION public.mint_named_draft();

CREATE FUNCTION public.notify_work_file_access() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND
     (OLD.archived_at, OLD.deleted_at) IS NOT DISTINCT FROM (NEW.archived_at, NEW.deleted_at) THEN
    RETURN NULL;
  END IF;
  PERFORM pg_notify('file_access_changed', json_build_object('workId', COALESCE(NEW.id, OLD.id))::text);
  RETURN NULL;
END;
$$;

CREATE TRIGGER works_notify_file_access
  AFTER DELETE OR UPDATE OF archived_at, deleted_at
  ON public.works FOR EACH ROW EXECUTE FUNCTION public.notify_work_file_access();

CREATE FUNCTION public.notify_thread_file_access() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  root_id uuid;
  old_draft_id text;
  new_draft_id text;
BEGIN
  IF TG_OP = 'UPDATE' AND
     (OLD.visibility, OLD.deleted_at, OLD.draft_id, OLD.created_by_user_id)
       IS NOT DISTINCT FROM
     (NEW.visibility, NEW.deleted_at, NEW.draft_id, NEW.created_by_user_id) THEN
    RETURN NULL;
  END IF;

  root_id := COALESCE(NEW.root_thread_id, OLD.root_thread_id);
  PERFORM pg_notify('file_access_changed', json_build_object('rootThreadId', root_id)::text);

  IF root_id = COALESCE(NEW.id, OLD.id) THEN
    old_draft_id := OLD.draft_id;
    new_draft_id := NEW.draft_id;
  ELSIF TG_OP <> 'UPDATE' OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at THEN
    -- A descendant can be the last live chat of a lineage naming the draft.
    SELECT root.draft_id INTO new_draft_id FROM public.threads root WHERE root.id = root_id;
  END IF;
  IF old_draft_id IS NOT NULL THEN
    PERFORM pg_notify('file_access_changed', json_build_object('draftId', old_draft_id)::text);
  END IF;
  IF new_draft_id IS NOT NULL AND new_draft_id IS DISTINCT FROM old_draft_id THEN
    PERFORM pg_notify('file_access_changed', json_build_object('draftId', new_draft_id)::text);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER threads_notify_file_access
  AFTER INSERT OR DELETE OR UPDATE OF visibility, deleted_at, draft_id, created_by_user_id
  ON public.threads FOR EACH ROW EXECUTE FUNCTION public.notify_thread_file_access();

CREATE FUNCTION public.notify_draft_file_access() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM pg_notify('file_access_changed', json_build_object('draftId', NEW.id)::text);
  RETURN NULL;
END;
$$;

CREATE TRIGGER drafts_notify_file_access
  AFTER UPDATE OF work_id, deleted_at ON public.drafts
  FOR EACH ROW WHEN ((OLD.work_id, OLD.deleted_at) IS DISTINCT FROM (NEW.work_id, NEW.deleted_at))
  EXECUTE FUNCTION public.notify_draft_file_access();

CREATE FUNCTION public.mint_work_default_draft() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A named Work always has a default draft: what a new chat of it writes into. The server may
  -- have inserted it first, under the id the client minted; otherwise it is minted here.
  IF NEW.is_no_work OR EXISTS (SELECT 1 FROM drafts WHERE work_id = NEW.id AND is_default) THEN
    RETURN NEW;
  END IF;
  INSERT INTO drafts (id, project_id, work_id, is_default, created_by)
    VALUES ((
      SELECT string_agg(substr('0123456789abcdefghijklmnopqrstuvwxyz', 1 + floor(random() * 36)::int, 1), '')
      FROM generate_series(1, 12)
    ), NEW.project_id, NEW.id, true, NEW.created_by_user_id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER works_mint_default_draft AFTER INSERT ON public.works FOR EACH ROW EXECUTE FUNCTION public.mint_work_default_draft();

CREATE FUNCTION public.create_space_owner() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO space_members (space_id, user_id, role) VALUES (NEW.id, NEW.user_id, 'owner');
  RETURN NEW;
END;
$$;

CREATE TRIGGER create_space_owner AFTER INSERT ON public.projects
    FOR EACH ROW EXECUTE FUNCTION public.create_space_owner();
