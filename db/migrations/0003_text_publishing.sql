CREATE TABLE "approval_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"post_version" integer NOT NULL,
	"agent_id" uuid NOT NULL,
	"api_key_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"status" text NOT NULL,
	"operation" text NOT NULL,
	"intent" jsonb NOT NULL,
	"intent_hash" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "approval_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "approval_test" CHECK (environment='test' and version>0),
	CONSTRAINT "approval_intent" CHECK (channel in ('rest','mcp') and post_version>0),
	CONSTRAINT "approval_status" CHECK (status in ('pending','approved','rejected','withdrawn','expired','invalidated'))
);
--> statement-breakpoint
CREATE TABLE "review_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"reviewer_id" uuid,
	"approval_id" uuid,
	"digest" text NOT NULL,
	"purpose" text NOT NULL,
	"binding" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "review_challenges_digest_unique" UNIQUE("digest"),
	CONSTRAINT "challenge_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "challenge_test" CHECK (environment='test' and version>0)
);
--> statement-breakpoint
CREATE TABLE "approval_decisions" (
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"reviewer_id" uuid,
	"status" text NOT NULL,
	"intent_hash" text NOT NULL,
	"reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_decisions_approval_id_unique" UNIQUE("approval_id"),
	CONSTRAINT "human_decision" CHECK ((status in ('approved','rejected'))=(reviewer_id is not null) and (status<>'rejected' or length(btrim(reason))>0))
);
--> statement-breakpoint
CREATE TABLE "agent_account_overrides" (
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"social_account_id" uuid NOT NULL,
	"autonomy" text NOT NULL,
	CONSTRAINT "policy_override" UNIQUE("policy_id","social_account_id"),
	CONSTRAINT "override_level" CHECK (autonomy in ('draft_only','approval_required','direct'))
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"available_at" timestamp (3) with time zone NOT NULL,
	"event_type" text NOT NULL,
	CONSTRAINT "outbox_publication_id_version_unique" UNIQUE("publication_id","version")
);
--> statement-breakpoint
CREATE TABLE "agent_brand_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"autonomy" text NOT NULL,
	CONSTRAINT "policy_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "policy_agent" UNIQUE("workspace_id","environment","brand_id","agent_id"),
	CONSTRAINT "policy_test" CHECK (environment='test' and version>0),
	CONSTRAINT "policy_level" CHECK (autonomy in ('draft_only','approval_required','direct'))
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"content" jsonb NOT NULL,
	"overrides" jsonb NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	CONSTRAINT "post_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "post_test" CHECK (environment='test' and version>0)
);
--> statement-breakpoint
CREATE TABLE "post_targets" (
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"social_account_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"post_id" uuid NOT NULL,
	"content" jsonb,
	CONSTRAINT "post_targets_post_id_social_account_id_unique" UNIQUE("post_id","social_account_id"),
	CONSTRAINT "post_targets_post_id_position_unique" UNIQUE("post_id","position"),
	CONSTRAINT "target_position" CHECK (position>=0)
);
--> statement-breakpoint
CREATE TABLE "publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"post_version" integer NOT NULL,
	"agent_id" uuid NOT NULL,
	"api_key_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"status" text NOT NULL,
	"social_account_id" uuid NOT NULL,
	"network" text NOT NULL,
	"destination_sequence" integer NOT NULL,
	"approval_id" uuid,
	"scheduled_at" timestamp (3) with time zone,
	"snapshot" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	CONSTRAINT "publication_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "destination_sequence" UNIQUE("post_id","social_account_id","destination_sequence"),
	CONSTRAINT "publication_test" CHECK (environment='test' and version>0),
	CONSTRAINT "publication_intent" CHECK (channel in ('rest','mcp') and post_version>0),
	CONSTRAINT "publication_state" CHECK (status in ('queued','scheduled','publishing','retry_scheduled','unknown','failed','missed','cancelled','published') and destination_sequence>0)
);
--> statement-breakpoint
CREATE TABLE "idempotency_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"key_digest" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"operation" text NOT NULL,
	"http_status" integer NOT NULL,
	"response_json" jsonb NOT NULL,
	"permissions" jsonb NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "receipt_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "receipt_key" UNIQUE("workspace_id","environment","key_digest"),
	CONSTRAINT "receipt_test" CHECK (environment='test' and version>0)
);
--> statement-breakpoint
CREATE TABLE "approval_targets" (
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"social_account_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"approval_id" uuid NOT NULL,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "approval_targets_approval_id_social_account_id_unique" UNIQUE("approval_id","social_account_id"),
	CONSTRAINT "approval_targets_approval_id_position_unique" UNIQUE("approval_id","position")
);
--> statement-breakpoint
CREATE TABLE "brand_reviewers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"enrollment_digest" text,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"revoked_at" timestamp (3) with time zone,
	"credential_id" text,
	"public_key" text,
	"counter" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "brand_reviewers_enrollment_digest_unique" UNIQUE("enrollment_digest"),
	CONSTRAINT "brand_reviewers_credential_id_unique" UNIQUE("credential_id"),
	CONSTRAINT "reviewer_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "reviewer_test" CHECK (environment='test' and version>0)
);
--> statement-breakpoint
CREATE TABLE "publication_revisions" (
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "publication_revisions_publication_id_version_unique" UNIQUE("publication_id","version")
);
--> statement-breakpoint
ALTER TABLE "social_accounts" DROP CONSTRAINT "demo_account_network";--> statement-breakpoint
ALTER TABLE "social_accounts" DROP CONSTRAINT "accounts_demo_only";--> statement-breakpoint
ALTER TABLE "social_accounts" ADD COLUMN "is_default" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_post_fk" FOREIGN KEY ("workspace_id","environment","brand_id","post_id") REFERENCES "public"."posts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_agent_fk" FOREIGN KEY ("environment","agent_id") REFERENCES "public"."agents"("environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_credential_fk" FOREIGN KEY ("environment","api_key_id") REFERENCES "public"."api_keys"("environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_challenges" ADD CONSTRAINT "review_challenges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_challenges" ADD CONSTRAINT "challenge_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_challenges" ADD CONSTRAINT "challenge_approval_fk" FOREIGN KEY ("workspace_id","environment","brand_id","approval_id") REFERENCES "public"."approval_requests"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_challenges" ADD CONSTRAINT "challenge_reviewer_fk" FOREIGN KEY ("workspace_id","environment","brand_id","reviewer_id") REFERENCES "public"."brand_reviewers"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_decisions" ADD CONSTRAINT "decision_approval_fk" FOREIGN KEY ("workspace_id","environment","brand_id","approval_id") REFERENCES "public"."approval_requests"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_decisions" ADD CONSTRAINT "decision_reviewer_fk" FOREIGN KEY ("workspace_id","environment","brand_id","reviewer_id") REFERENCES "public"."brand_reviewers"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_account_overrides" ADD CONSTRAINT "agent_account_overrides_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_account_overrides" ADD CONSTRAINT "override_policy_fk" FOREIGN KEY ("workspace_id","environment","brand_id","policy_id") REFERENCES "public"."agent_brand_policies"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_account_overrides" ADD CONSTRAINT "override_account_fk" FOREIGN KEY ("workspace_id","environment","brand_id","social_account_id") REFERENCES "public"."social_accounts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_publication_fk" FOREIGN KEY ("workspace_id","environment","brand_id","publication_id") REFERENCES "public"."publications"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_brand_policies" ADD CONSTRAINT "agent_brand_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_brand_policies" ADD CONSTRAINT "policy_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_brand_policies" ADD CONSTRAINT "policy_agent_fk" FOREIGN KEY ("environment","agent_id") REFERENCES "public"."agents"("environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "post_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_targets" ADD CONSTRAINT "post_targets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_targets" ADD CONSTRAINT "target_post_fk" FOREIGN KEY ("workspace_id","environment","brand_id","post_id") REFERENCES "public"."posts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_targets" ADD CONSTRAINT "target_account_fk" FOREIGN KEY ("workspace_id","environment","brand_id","social_account_id") REFERENCES "public"."social_accounts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publication_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publication_post_fk" FOREIGN KEY ("workspace_id","environment","brand_id","post_id") REFERENCES "public"."posts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publication_agent_fk" FOREIGN KEY ("environment","agent_id") REFERENCES "public"."agents"("environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publication_credential_fk" FOREIGN KEY ("environment","api_key_id") REFERENCES "public"."api_keys"("environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publication_approval_fk" FOREIGN KEY ("workspace_id","environment","brand_id","approval_id") REFERENCES "public"."approval_requests"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publication_account_fk" FOREIGN KEY ("workspace_id","environment","brand_id","social_account_id") REFERENCES "public"."social_accounts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_records" ADD CONSTRAINT "receipt_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_targets" ADD CONSTRAINT "approval_targets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_targets" ADD CONSTRAINT "review_target_approval_fk" FOREIGN KEY ("workspace_id","environment","brand_id","approval_id") REFERENCES "public"."approval_requests"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_targets" ADD CONSTRAINT "review_target_account_fk" FOREIGN KEY ("workspace_id","environment","brand_id","social_account_id") REFERENCES "public"."social_accounts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_reviewers" ADD CONSTRAINT "brand_reviewers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_reviewers" ADD CONSTRAINT "brand_reviewers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_reviewers" ADD CONSTRAINT "reviewer_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_revisions" ADD CONSTRAINT "publication_revisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_revisions" ADD CONSTRAINT "revision_publication_fk" FOREIGN KEY ("workspace_id","environment","brand_id","publication_id") REFERENCES "public"."publications"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_page" ON "approval_requests" USING btree ("workspace_id","environment","brand_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "approval_pending" ON "approval_requests" USING btree ("expires_at") WHERE status='pending';--> statement-breakpoint
CREATE INDEX "approval_post" ON "approval_requests" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "outbox_due" ON "outbox" USING btree ("available_at");--> statement-breakpoint
CREATE INDEX "post_page" ON "posts" USING btree ("workspace_id","environment","brand_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "publication_page" ON "publications" USING btree ("workspace_id","environment","brand_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "one_active_destination" ON "publications" USING btree ("post_id","social_account_id") WHERE status in ('queued','scheduled','publishing','retry_scheduled','unknown');--> statement-breakpoint
CREATE INDEX "receipt_ttl" ON "idempotency_records" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "default_brand_network" ON "social_accounts" USING btree ("workspace_id","environment","brand_id","network") WHERE is_default;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "accounts_demo_only" CHECK (environment='test' and behavior in ('success','fail_permanent','fail_retryable_then_success','rate_limited','timeout_unknown','reconnect_required') and network in ('x','bluesky','linkedin') and version>0);