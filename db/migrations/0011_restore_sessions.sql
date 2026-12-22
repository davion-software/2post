CREATE TABLE "restore_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"environment" text NOT NULL,
	"recovery_point" timestamp (3) with time zone NOT NULL,
	"stopped_at" timestamp (3) with time zone NOT NULL,
	"quarantined" integer NOT NULL,
	"released_at" timestamp (3) with time zone,
	"review_id" uuid,
	CONSTRAINT "restore_state" CHECK (environment in ('test','live') and version>0 and quarantined>=0 and recovery_point<=stopped_at and (released_at is null)=(review_id is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "restore_open" ON "restore_sessions" USING btree ("environment") WHERE released_at is null;