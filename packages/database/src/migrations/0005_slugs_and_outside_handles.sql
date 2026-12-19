CREATE TABLE "outside_handles" (
	"handle" text PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slugs" (
	"scope" text NOT NULL,
	"slug" text COLLATE "C" NOT NULL,
	"base" text NOT NULL,
	"target" text NOT NULL,
	"current" boolean NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slugs_scope_slug_pk" PRIMARY KEY("scope","slug")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "slugs_current_target" ON "slugs" USING btree ("scope","target") WHERE "slugs"."current";--> statement-breakpoint
CREATE INDEX "slugs_target_base" ON "slugs" USING btree ("scope","target","base");
