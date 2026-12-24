CREATE TABLE "provider_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"network" text NOT NULL,
	"funded_micros" bigint DEFAULT 0 NOT NULL,
	"spent_micros" bigint DEFAULT 0 NOT NULL,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"monthly_ceiling_micros" bigint DEFAULT 0 NOT NULL,
	"month_start" timestamp with time zone NOT NULL,
	"month_spent_micros" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "provider_budgets_network_unique" UNIQUE("network"),
	CONSTRAINT "provider_budget_valid" CHECK (network='x' and funded_micros>=0 and spent_micros>=0 and reserved_micros>=0 and monthly_ceiling_micros>=0 and month_spent_micros>=0 and version>0)
);
--> statement-breakpoint
CREATE TABLE "publication_x_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"submission_generation" integer NOT NULL,
	"content_version" integer NOT NULL,
	"cycle_start" timestamp (3) with time zone NOT NULL,
	"status" text NOT NULL,
	"price_version" text NOT NULL,
	"bonus_micros" bigint DEFAULT 0 NOT NULL,
	"purchased_micros" bigint DEFAULT 0 NOT NULL,
	"held_provider_micros" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "x_charge_valid" CHECK (environment='live' and version>0 and submission_generation>0 and status in ('reserved','captured','released') and bonus_micros>=0 and purchased_micros>=0 and bonus_micros+purchased_micros>0 and held_provider_micros>=0 and (status='reserved' or held_provider_micros=0))
);
--> statement-breakpoint
ALTER TABLE "social_accounts" DROP CONSTRAINT "account_provider";--> statement-breakpoint
ALTER TABLE "connect_sessions" DROP CONSTRAINT "connect_state";--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD COLUMN "bonus_spent_micros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD COLUMN "bonus_reserved_micros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD COLUMN "purchased_spent_micros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD COLUMN "purchased_reserved_micros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD COLUMN "x_limit" integer DEFAULT 50 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD COLUMN "x_used" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD COLUMN "x_reserved" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "publication_x_charges" ADD CONSTRAINT "publication_x_charges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_x_charges" ADD CONSTRAINT "live_x_charge_publication_fk" FOREIGN KEY ("workspace_id","environment","brand_id","publication_id") REFERENCES "public"."publications"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "x_charge_history" ON "publication_x_charges" USING btree ("publication_id","submission_generation");--> statement-breakpoint
CREATE UNIQUE INDEX "one_x_charge" ON "publication_x_charges" USING btree ("publication_id","submission_generation") WHERE status in ('reserved','captured');--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "account_provider" CHECK (environment='test' and behavior in ('success','fail_permanent','fail_retryable_then_success','rate_limited','timeout_unknown','reconnect_required','processing') and network in ('x','bluesky','linkedin') and version>0 or (environment='live' and network in ('x','bluesky','linkedin') and account_type='personal' and external_account_id is not null and behavior='oauth' and version>0));--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD CONSTRAINT "allocation_x" CHECK (x_limit>=0 and x_used>=0 and x_reserved>=0 and bonus_spent_micros>=0 and bonus_reserved_micros>=0 and purchased_spent_micros>=0 and purchased_reserved_micros>=0 and bonus_spent_micros+bonus_reserved_micros<=bonus_micros and purchased_spent_micros+purchased_reserved_micros<=purchased_micros);--> statement-breakpoint
ALTER TABLE "connect_sessions" ADD CONSTRAINT "connect_state" CHECK (status in ('pending','starting','authorizing','exchanging','completed','failed','expired') and (status='completed')=(social_account_id is not null) and (environment='test' or network in ('x','bluesky','linkedin')));