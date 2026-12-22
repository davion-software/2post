CREATE TABLE "brand_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"origin_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "import_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "brand_history_transfer_id_kind_origin_id_unique" UNIQUE("transfer_id","kind","origin_id"),
	CONSTRAINT "import_environment" CHECK (environment in ('test','live') and version>0)
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"replay_number" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp (3) with time zone,
	CONSTRAINT "hook_delivery_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "webhook_deliveries_event_id_endpoint_id_replay_number_unique" UNIQUE("event_id","endpoint_id","replay_number"),
	CONSTRAINT "hook_delivery_environment" CHECK (environment in ('test','live') and version>0),
	CONSTRAINT "hook_delivery_valid" CHECK (status in ('pending','delivering','retry','delivered','dead','cancelled') and attempt_count between 0 and 8 and replay_number>=0 and (status='delivered')=(delivered_at is not null))
);
--> statement-breakpoint
CREATE TABLE "webhook_delivery_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"delivery_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"result" text DEFAULT 'started' NOT NULL,
	"http_status" integer,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "webhook_delivery_attempts_delivery_id_ordinal_unique" UNIQUE("delivery_id","ordinal"),
	CONSTRAINT "hook_attempt_valid" CHECK (ordinal between 1 and 8 and version>0 and (result='started')=(finished_at is null))
);
--> statement-breakpoint
CREATE TABLE "webhook_endpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"api_key_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"url" text NOT NULL,
	"event_types" text[] NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"secret_ciphertext" text,
	"previous_ciphertext" text,
	"overlap_until" timestamp (3) with time zone,
	"failed_since" timestamp (3) with time zone,
	CONSTRAINT "hook_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "hook_environment" CHECK (environment in ('test','live') and version>0),
	CONSTRAINT "hook_valid" CHECK (status in ('active','paused','disabled','revoked') and (status='revoked')=(secret_ciphertext is null) and cardinality(event_types)>0 and (previous_ciphertext is null)=(overlap_until is null))
);
--> statement-breakpoint
CREATE TABLE "public_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"position" bigint GENERATED ALWAYS AS IDENTITY (sequence name "public_events_position_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"event_type" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"resource_version" bigint NOT NULL,
	"social_account_id" uuid,
	"body" text NOT NULL,
	CONSTRAINT "public_event_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "public_events_brand_id_resource_id_resource_version_event_type_unique" UNIQUE("brand_id","resource_id","resource_version","event_type"),
	CONSTRAINT "public_event_environment" CHECK (environment in ('test','live') and version>0),
	CONSTRAINT "event_version" CHECK (resource_version>0 and version=1)
);
--> statement-breakpoint
CREATE TABLE "brand_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"destination_workspace_id" uuid NOT NULL,
	"destination_id" uuid NOT NULL,
	"source_owner" uuid NOT NULL,
	"target_owner" uuid NOT NULL,
	"source_key" uuid NOT NULL,
	"target_key" uuid,
	"manifest" jsonb NOT NULL,
	"digest" text NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	CONSTRAINT "transfer_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "transfer_environment" CHECK (environment in ('test','live') and version>0),
	CONSTRAINT "transfer_valid" CHECK (workspace_id<>destination_workspace_id and status in ('proposed','accepted','staged','completed','aborted') and (status in ('proposed','aborted') or target_key is not null))
);
--> statement-breakpoint
ALTER TABLE "brand_history" ADD CONSTRAINT "brand_history_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_history" ADD CONSTRAINT "brand_history_transfer_id_brand_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."brand_transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_history" ADD CONSTRAINT "import_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "hook_delivery_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "delivery_hook" FOREIGN KEY ("workspace_id","environment","brand_id","endpoint_id") REFERENCES "public"."webhook_endpoints"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "delivery_event" FOREIGN KEY ("workspace_id","environment","brand_id","event_id") REFERENCES "public"."public_events"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ADD CONSTRAINT "webhook_delivery_attempts_delivery_id_webhook_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."webhook_deliveries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "hook_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "public_events" ADD CONSTRAINT "public_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "public_events" ADD CONSTRAINT "public_event_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_transfers" ADD CONSTRAINT "brand_transfers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_transfers" ADD CONSTRAINT "brand_transfers_source_owner_users_id_fk" FOREIGN KEY ("source_owner") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_transfers" ADD CONSTRAINT "brand_transfers_target_owner_users_id_fk" FOREIGN KEY ("target_owner") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_transfers" ADD CONSTRAINT "brand_transfers_source_key_api_keys_id_fk" FOREIGN KEY ("source_key") REFERENCES "public"."api_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_transfers" ADD CONSTRAINT "brand_transfers_target_key_api_keys_id_fk" FOREIGN KEY ("target_key") REFERENCES "public"."api_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_transfers" ADD CONSTRAINT "transfer_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_transfers" ADD CONSTRAINT "transfer_destination" FOREIGN KEY ("destination_workspace_id","environment","destination_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_page" ON "brand_history" USING btree ("workspace_id","environment","brand_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "hook_due" ON "webhook_deliveries" USING btree ("next_attempt_at") WHERE status in ('pending','delivering','retry');--> statement-breakpoint
CREATE INDEX "hook_history" ON "webhook_deliveries" USING btree ("endpoint_id","created_at","id");--> statement-breakpoint
CREATE INDEX "hook_page" ON "webhook_endpoints" USING btree ("workspace_id","environment","brand_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "event_feed" ON "public_events" USING btree ("workspace_id","environment","position");--> statement-breakpoint
CREATE UNIQUE INDEX "transfer_open" ON "brand_transfers" USING btree ("brand_id") WHERE status not in ('completed','aborted');