CREATE TABLE "erasures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"scope" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"status" text NOT NULL,
	"summary" jsonb NOT NULL,
	"completed_at" timestamp (3) with time zone,
	CONSTRAINT "erasure_target" UNIQUE("scope","resource_id"),
	CONSTRAINT "erasure_state" CHECK (scope in ('workspace','post','media','account') and status in ('waiting_outcome','completed') and (status='completed')=(completed_at is not null) and reference ~ '^[A-Za-z0-9._-]{1,64}$' and version>0)
);
--> statement-breakpoint
ALTER TABLE "brands" DROP CONSTRAINT "brand_valid";--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brand_valid" CHECK (environment in ('test','live') and status in ('active','frozen','staging','transferred','erased') and length(btrim(name))>0 and version>0);