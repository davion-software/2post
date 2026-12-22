CREATE TABLE "connect_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"network" text NOT NULL,
	"api_key_id" uuid NOT NULL,
	"link_digest" text NOT NULL,
	"browser_digest" text,
	"state_digest" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"sealed_attempt" text,
	"social_account_id" uuid,
	"requested_id" uuid,
	"error" text,
	CONSTRAINT "connect_sessions_link_digest_unique" UNIQUE("link_digest"),
	CONSTRAINT "connect_sessions_state_digest_unique" UNIQUE("state_digest"),
	CONSTRAINT "connect_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "connect_environment" CHECK (environment in ('test','live') and version>0),
	CONSTRAINT "connect_state" CHECK (status in ('pending','starting','authorizing','exchanging','completed','failed','expired') and (status='completed')=(social_account_id is not null) and (environment='test' or network='bluesky'))
);
--> statement-breakpoint
CREATE TABLE "social_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"social_account_id" uuid NOT NULL,
	"sealed_session" text NOT NULL,
	"refresh_token_id" uuid,
	"refresh_until" timestamp (3) with time zone,
	CONSTRAINT "social_credentials_social_account_id_unique" UNIQUE("social_account_id"),
	CONSTRAINT "credential_live" CHECK (environment='live' and version>0 and (refresh_token_id is null)=(refresh_until is null))
);
--> statement-breakpoint
CREATE TABLE "publication_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"submission_generation" integer NOT NULL,
	"cycle_start" timestamp (3) with time zone NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "usage_generation" UNIQUE("publication_id","submission_generation"),
	CONSTRAINT "usage_live" CHECK (environment='live' and version>0 and status in ('reserved','used','released'))
);
--> statement-breakpoint
ALTER TABLE "social_accounts" DROP CONSTRAINT "accounts_demo_only";--> statement-breakpoint
ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_test";--> statement-breakpoint
ALTER TABLE "review_challenges" DROP CONSTRAINT "challenge_test";--> statement-breakpoint
ALTER TABLE "agent_brand_policies" DROP CONSTRAINT "policy_test";--> statement-breakpoint
ALTER TABLE "posts" DROP CONSTRAINT "post_test";--> statement-breakpoint
ALTER TABLE "publications" DROP CONSTRAINT "publication_test";--> statement-breakpoint
ALTER TABLE "idempotency_records" DROP CONSTRAINT "receipt_test";--> statement-breakpoint
ALTER TABLE "brand_reviewers" DROP CONSTRAINT "reviewer_test";--> statement-breakpoint
ALTER TABLE "social_accounts" ADD COLUMN "external_account_id" text;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD COLUMN "disconnected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connect_sessions" ADD CONSTRAINT "connect_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connect_sessions" ADD CONSTRAINT "connect_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connect_sessions" ADD CONSTRAINT "connected_account_fk" FOREIGN KEY ("workspace_id","environment","brand_id","social_account_id") REFERENCES "public"."social_accounts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connect_sessions" ADD CONSTRAINT "reconnect_account" FOREIGN KEY ("workspace_id","environment","brand_id","requested_id") REFERENCES "public"."social_accounts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connect_sessions" ADD CONSTRAINT "connect_actor" FOREIGN KEY ("environment","api_key_id") REFERENCES "public"."api_keys"("environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_credentials" ADD CONSTRAINT "social_credentials_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_credentials" ADD CONSTRAINT "credential_account_fk" FOREIGN KEY ("workspace_id","environment","brand_id","social_account_id") REFERENCES "public"."social_accounts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_usage" ADD CONSTRAINT "publication_usage_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_usage" ADD CONSTRAINT "live_usage_publication_fk" FOREIGN KEY ("workspace_id","environment","brand_id","publication_id") REFERENCES "public"."publications"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connect_expiry" ON "connect_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "one_publication_unit" ON "publication_usage" USING btree ("publication_id") WHERE status in ('reserved','used');--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_external_identity" UNIQUE("workspace_id","environment","network","external_account_id");--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_disconnect" CHECK (disconnected_at is null or (not active and not is_default));--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "account_provider" CHECK (environment='test' and behavior in ('success','fail_permanent','fail_retryable_then_success','rate_limited','timeout_unknown','reconnect_required','processing') and network in ('x','bluesky','linkedin') and version>0 or (environment='live' and network='bluesky' and account_type='personal' and external_account_id is not null and behavior='oauth' and version>0));--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_environment" CHECK (environment in ('test','live') and version>0);--> statement-breakpoint
ALTER TABLE "review_challenges" ADD CONSTRAINT "challenge_environment" CHECK (environment in ('test','live') and version>0);--> statement-breakpoint
ALTER TABLE "agent_brand_policies" ADD CONSTRAINT "policy_environment" CHECK (environment in ('test','live') and version>0);--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "post_environment" CHECK (environment in ('test','live') and version>0);--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publication_environment" CHECK (environment in ('test','live') and version>0);--> statement-breakpoint
ALTER TABLE "idempotency_records" ADD CONSTRAINT "receipt_environment" CHECK (environment in ('test','live') and version>0);--> statement-breakpoint
ALTER TABLE "brand_reviewers" ADD CONSTRAINT "reviewer_environment" CHECK (environment in ('test','live') and version>0);