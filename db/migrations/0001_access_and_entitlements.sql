ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_id_owner_user_id_unique" UNIQUE("id","owner_user_id");--> statement-breakpoint
CREATE TABLE "brands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"name" text NOT NULL,
	"lineage_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	CONSTRAINT "brands_workspace_id_environment_id_unique" UNIQUE("workspace_id","environment","id"),
	CONSTRAINT "brand_valid" CHECK (environment in ('test','live') and status in ('active','frozen','staging','transferred') and length(btrim(name))>0 and version>0)
);--> statement-breakpoint
CREATE TABLE "social_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"network" text NOT NULL,
	"name" text NOT NULL,
	"behavior" text NOT NULL,
	CONSTRAINT "social_accounts_workspace_id_environment_brand_id_id_unique" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "demo_account_network" UNIQUE("workspace_id","environment","brand_id","network"),
	CONSTRAINT "accounts_demo_only" CHECK (environment='test' and behavior='success' and network in ('x','bluesky','linkedin') and version>0)
);--> statement-breakpoint
CREATE TABLE "agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"home_workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	CONSTRAINT "agents_home_workspace_id_environment_id_unique" UNIQUE("home_workspace_id","environment","id"),
	CONSTRAINT "agents_environment_id_unique" UNIQUE("environment","id"),
	CONSTRAINT "agent_valid" CHECK (environment in ('test','live') and status in ('active','disabled') and length(btrim(name))>0 and version>0)
);--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"name" text NOT NULL,
	"agent_id" uuid,
	"created_by_user_id" uuid NOT NULL,
	"issued_by_api_key_id" uuid,
	"lookup_prefix" text NOT NULL,
	"last_four" text NOT NULL,
	"key_digest" text NOT NULL,
	"pepper_key_id" text NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "api_keys_lookup_prefix_unique" UNIQUE("lookup_prefix"),
	CONSTRAINT "api_keys_key_digest_unique" UNIQUE("key_digest"),
	CONSTRAINT "api_keys_workspace_id_environment_id_unique" UNIQUE("workspace_id","environment","id"),
	CONSTRAINT "api_keys_environment_id_unique" UNIQUE("environment","id"),
	CONSTRAINT "api_keys_workspace_id_environment_agent_id_id_unique" UNIQUE("workspace_id","environment","agent_id","id"),
	CONSTRAINT "key_valid" CHECK (environment in ('test','live') and length(btrim(name))>0 and version>0 and length(last_four)=4 and length(key_digest)=64 and left(lookup_prefix,8)='2p_'||environment||'_')
);--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"api_key_id" uuid,
	"action" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_scope" CHECK (environment in ('live','test') and channel in ('operator','rest','mcp'))
);--> statement-breakpoint
CREATE TABLE "access_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"agent_id" uuid,
	"agency_workspace_id" uuid,
	"parent_grant_id" uuid,
	"brand_id" uuid,
	"social_account_id" uuid,
	"action" text NOT NULL,
	"autonomy" text NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by_credential_id" uuid NOT NULL,
	CONSTRAINT "access_grants_workspace_id_environment_id_unique" UNIQUE("workspace_id","environment","id"),
	CONSTRAINT "grant_beneficiary" CHECK (num_nonnulls(agent_id,agency_workspace_id)=1 and (agency_workspace_id is null or (agency_workspace_id<>workspace_id and brand_id is not null and parent_grant_id is null))),
	CONSTRAINT "grant_scope" CHECK ((social_account_id is null or brand_id is not null) and autonomy in ('draft_only','approval_required','direct') and version>0 and action not in ('keys:manage','autonomy:manage','brands:manage'))
);--> statement-breakpoint
CREATE TABLE "test_provisioning" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"reference" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"api_key_id" uuid NOT NULL,
	CONSTRAINT "test_provisioning_reference_unique" UNIQUE("reference"),
	CONSTRAINT "invitation_test" CHECK (environment='test' and version>0)
);--> statement-breakpoint
CREATE TABLE "subscription_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"accounts" integer DEFAULT 0 NOT NULL,
	"publications" integer DEFAULT 0 NOT NULL,
	"storage_bytes" bigint DEFAULT 0 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"purchased_micros" bigint DEFAULT 0 NOT NULL,
	"bonus_micros" bigint DEFAULT 0 NOT NULL,
	"active_accounts" integer DEFAULT 0 NOT NULL,
	"occupied_bytes" bigint DEFAULT 0 NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "subscription_allocations_workspace_id_unique" UNIQUE("workspace_id"),
	CONSTRAINT "allocation_valid" CHECK (accounts>=0 and publications>=0 and storage_bytes>=0 and version>0 and bonus_micros>=0 and purchased_micros>=0 and active_accounts>=0 and occupied_bytes>=0 and used>=0 and reserved>=0)
);--> statement-breakpoint
CREATE TABLE "commercial_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"fingerprint" text NOT NULL,
	"subscription_id" uuid,
	"workspace_id" uuid,
	"operation" text NOT NULL,
	"amount_cents" bigint DEFAULT 0 NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commercial_ledger_reference_unique" UNIQUE("reference"),
	CONSTRAINT "ledger_valid" CHECK (amount_cents>=0 and length(btrim(reference))>0)
);--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"accounts" integer DEFAULT 0 NOT NULL,
	"publications" integer DEFAULT 0 NOT NULL,
	"storage_bytes" bigint DEFAULT 0 NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"catalog" text DEFAULT '1.0' NOT NULL,
	"plan" text NOT NULL,
	"anchor" timestamp with time zone NOT NULL,
	"cycle_start" timestamp with time zone NOT NULL,
	"cycle_end" timestamp with time zone NOT NULL,
	"account_blocks" integer DEFAULT 0 NOT NULL,
	"publication_blocks" integer DEFAULT 0 NOT NULL,
	"storage_blocks" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "subscriptions_owner_user_id_unique" UNIQUE("owner_user_id"),
	CONSTRAINT "subscriptions_id_owner_user_id_unique" UNIQUE("id","owner_user_id"),
	CONSTRAINT "subscription_valid" CHECK (accounts>=0 and publications>=0 and storage_bytes>=0 and version>0 and cycle_start<cycle_end and anchor<=cycle_start and plan in ('Sandbox','Builder','Pro') and account_blocks>=0 and storage_blocks>=0 and publication_blocks>=0)
);--> statement-breakpoint
CREATE TABLE "subscription_x_grants" (
	"subscription_id" uuid PRIMARY KEY NOT NULL,
	"payment_reference" text NOT NULL,
	"amount_micros" bigint DEFAULT 10000000 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_x_grants_payment_reference_unique" UNIQUE("payment_reference"),
	CONSTRAINT "single_welcome_amount" CHECK (amount_micros=10000000)
);--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "fk_account_brand" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_home_workspace_id_workspaces_id_fk" FOREIGN KEY ("home_workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "fk_key_agent" FOREIGN KEY ("workspace_id","environment","agent_id") REFERENCES "public"."agents"("home_workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "fk_key_parent" FOREIGN KEY ("workspace_id","environment","issued_by_api_key_id") REFERENCES "public"."api_keys"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "fk_audit_key" FOREIGN KEY ("environment","api_key_id") REFERENCES "public"."api_keys"("environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_agency_workspace_id_workspaces_id_fk" FOREIGN KEY ("agency_workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "fk_grant_parent" FOREIGN KEY ("workspace_id","environment","parent_grant_id") REFERENCES "public"."access_grants"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "fk_grant_brand" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "fk_grant_account" FOREIGN KEY ("workspace_id","environment","brand_id","social_account_id") REFERENCES "public"."social_accounts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "fk_grant_agent" FOREIGN KEY ("environment","agent_id") REFERENCES "public"."agents"("environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "fk_grant_issuer" FOREIGN KEY ("environment","created_by_credential_id") REFERENCES "public"."api_keys"("environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_provisioning" ADD CONSTRAINT "test_provisioning_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_provisioning" ADD CONSTRAINT "fk_invite_brand" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_provisioning" ADD CONSTRAINT "fk_invite_key" FOREIGN KEY ("workspace_id","environment","agent_id","api_key_id") REFERENCES "public"."api_keys"("workspace_id","environment","agent_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD CONSTRAINT "fk_allocation_subscription" FOREIGN KEY ("subscription_id","owner_user_id") REFERENCES "public"."subscriptions"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD CONSTRAINT "fk_allocation_owner" FOREIGN KEY ("workspace_id","owner_user_id") REFERENCES "public"."workspaces"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_ledger" ADD CONSTRAINT "commercial_ledger_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_ledger" ADD CONSTRAINT "commercial_ledger_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_x_grants" ADD CONSTRAINT "subscription_x_grants_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_x_grants" ADD CONSTRAINT "fk_welcome_payment" FOREIGN KEY ("payment_reference") REFERENCES "public"."commercial_ledger"("reference") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brand_active_lineage" ON "brands" USING btree ("environment","lineage_id") WHERE status in ('active','frozen');--> statement-breakpoint
CREATE INDEX "brand_list" ON "brands" USING btree ("workspace_id","environment","created_at","id");--> statement-breakpoint
CREATE INDEX "audit_tenant" ON "audit_events" USING btree ("workspace_id","environment","created_at");--> statement-breakpoint
CREATE INDEX "grant_agent" ON "access_grants" USING btree ("agent_id","environment","workspace_id");--> statement-breakpoint
CREATE INDEX "grant_parent" ON "access_grants" USING btree ("parent_grant_id");--> statement-breakpoint
CREATE INDEX "grant_agency" ON "access_grants" USING btree ("agency_workspace_id","environment");--> statement-breakpoint
CREATE INDEX "allocation_subscription" ON "subscription_allocations" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "ledger_subscription" ON "commercial_ledger" USING btree ("subscription_id","created_at");
