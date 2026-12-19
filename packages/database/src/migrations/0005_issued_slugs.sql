CREATE TABLE "issued_slugs" (
	"scope" text NOT NULL,
	"slug" text COLLATE "C" NOT NULL,
	"base" text NOT NULL,
	"suffix" integer NOT NULL,
	"target" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issued_slugs_scope_slug_pk" PRIMARY KEY("scope","slug"),
	CONSTRAINT "issued_slugs_target_base" UNIQUE("scope","target","base")
);
--> statement-breakpoint
CREATE INDEX "issued_slugs_base_suffix" ON "issued_slugs" USING btree ("scope","base","suffix");
