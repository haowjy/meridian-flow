CREATE TABLE "secrets_sealing_key_check" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"check_value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "secrets_sealing_key_check_singleton" CHECK ("secrets_sealing_key_check"."singleton")
);
