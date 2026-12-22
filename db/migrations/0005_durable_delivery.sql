CREATE TABLE "publication_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"submission_generation" integer NOT NULL,
	"social_account_id" uuid NOT NULL,
	"content_version" integer NOT NULL,
	"claim_token" uuid DEFAULT gen_random_uuid() NOT NULL,
	"claimed_at" timestamp (3) with time zone NOT NULL,
	"lease_until" timestamp (3) with time zone NOT NULL,
	"dispatch_started_at" timestamp (3) with time zone,
	"finished_at" timestamp (3) with time zone,
	"outcome" text,
	"processing_reference" text,
	"poll_until" timestamp (3) with time zone,
	"error_code" text,
	"external_id" text,
	"cost_micros" integer DEFAULT 0 NOT NULL,
	"cost_class" text,
	"price_version" text,
	CONSTRAINT "publication_attempts_claim_token_unique" UNIQUE("claim_token"),
	CONSTRAINT "attempt_generation" UNIQUE("publication_id","submission_generation","id"),
	CONSTRAINT "attempt_outcome" CHECK (version>0 and submission_generation>0 and (finished_at is null)=(outcome is null) and (outcome is null or outcome in ('abandoned','published','failed','unknown')) and (processing_reference is null or dispatch_started_at is not null))
);
--> statement-breakpoint
CREATE TABLE "rate_limit_buckets" (
	"bucket" text PRIMARY KEY NOT NULL,
	"window_start" timestamp (3) with time zone NOT NULL,
	"used" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	CONSTRAINT "positive_rate" CHECK (used>=0 and version>0)
);
--> statement-breakpoint
CREATE TABLE "publication_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"submission_generation" integer NOT NULL,
	"attempt_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"event_type" text NOT NULL,
	"api_key_id" uuid,
	"channel" text NOT NULL,
	"details" jsonb NOT NULL,
	CONSTRAINT "event_channel" CHECK (channel in ('system','mcp','rest') and (channel='system')=(api_key_id is null))
);
--> statement-breakpoint
CREATE TABLE "simulation_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"submission_generation" integer NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"cycle_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"dedupe" text NOT NULL,
	"units" integer DEFAULT 0 NOT NULL,
	"x_slots" integer DEFAULT 0 NOT NULL,
	"bonus_micros" bigint DEFAULT 0 NOT NULL,
	"purchased_micros" bigint DEFAULT 0 NOT NULL,
	"provider_micros" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "simulation_ledger_dedupe_unique" UNIQUE("dedupe"),
	CONSTRAINT "simulation_ledger_test" CHECK (environment='test' and submission_generation>0 and kind in ('reserve','release','capture','dispatch','adjustment') and (units=0 or (x_slots=0 and purchased_micros=0 and bonus_micros=0 and provider_micros=0)))
);
--> statement-breakpoint
CREATE TABLE "simulation_provider_budget" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"app" text NOT NULL,
	"funded_micros" bigint DEFAULT 0 NOT NULL,
	"ceiling_micros" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "simulation_provider_budget_app_unique" UNIQUE("app"),
	CONSTRAINT "budget_only" CHECK (app='test:x' and funded_micros>=0 and ceiling_micros>=0 and version>0)
);
--> statement-breakpoint
CREATE TABLE "simulation_limits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"cycle_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"units" integer NOT NULL,
	"x_limit" integer NOT NULL,
	"bonus_micros" bigint DEFAULT 0 NOT NULL,
	"purchased_micros" bigint DEFAULT 0 NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	CONSTRAINT "simulation_limits_workspace_id_environment_unique" UNIQUE("workspace_id","environment"),
	CONSTRAINT "simulation_only" CHECK (environment='test' and units>=0 and x_limit>=0 and bonus_micros>=0 and purchased_micros>=0 and version>0)
);
--> statement-breakpoint
ALTER TABLE "social_accounts" DROP CONSTRAINT "accounts_demo_only";--> statement-breakpoint
ALTER TABLE "social_accounts" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD COLUMN "publication_id" uuid;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "sent_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "submission_generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "content_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "next_attempt_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "execution_phase" text;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "external_url" text;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "error_code" text;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "duplicate_risk_acknowledged" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "late" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "late_by_seconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "publication_attempts" ADD CONSTRAINT "publication_attempts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publication_account_scope" UNIQUE("workspace_id","environment","brand_id","id","social_account_id");--> statement-breakpoint
ALTER TABLE "publication_attempts" ADD CONSTRAINT "attempt_destination" FOREIGN KEY ("workspace_id","environment","brand_id","publication_id","social_account_id") REFERENCES "public"."publications"("workspace_id","environment","brand_id","id","social_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_attempts" ADD CONSTRAINT "attempt_revision" FOREIGN KEY ("publication_id","content_version") REFERENCES "public"."publication_revisions"("publication_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_events" ADD CONSTRAINT "publication_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_events" ADD CONSTRAINT "execution_event_publication_fk" FOREIGN KEY ("workspace_id","environment","brand_id","publication_id") REFERENCES "public"."publications"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_events" ADD CONSTRAINT "event_attempt" FOREIGN KEY ("publication_id","submission_generation","attempt_id") REFERENCES "public"."publication_attempts"("publication_id","submission_generation","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_events" ADD CONSTRAINT "event_actor" FOREIGN KEY ("environment","api_key_id") REFERENCES "public"."api_keys"("environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulation_ledger" ADD CONSTRAINT "simulation_ledger_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulation_ledger" ADD CONSTRAINT "simulation_usage_publication_fk" FOREIGN KEY ("workspace_id","environment","brand_id","publication_id") REFERENCES "public"."publications"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulation_limits" ADD CONSTRAINT "simulation_limits_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "one_active_attempt" ON "publication_attempts" USING btree ("social_account_id") WHERE finished_at is null;--> statement-breakpoint
CREATE INDEX "attempt_repair" ON "publication_attempts" USING btree ("lease_until") WHERE finished_at is null;--> statement-breakpoint
CREATE INDEX "execution_history" ON "publication_events" USING btree ("publication_id","created_at");--> statement-breakpoint
CREATE INDEX "simulation_usage_cycle" ON "simulation_ledger" USING btree ("workspace_id","cycle_id");--> statement-breakpoint
CREATE INDEX "simulation_usage_history" ON "simulation_ledger" USING btree ("publication_id","submission_generation");--> statement-breakpoint
CREATE INDEX "approval_publication" ON "approval_requests" USING btree ("publication_id");--> statement-breakpoint
CREATE INDEX "publication_due" ON "publications" USING btree ("status","next_attempt_at","scheduled_at");--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "accounts_demo_only" CHECK (environment='test' and behavior in ('success','fail_permanent','fail_retryable_then_success','rate_limited','timeout_unknown','reconnect_required','processing') and network in ('x','bluesky','linkedin') and version>0);--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publication_versions" CHECK (submission_generation>0 and content_version>0 and late_by_seconds>=0);