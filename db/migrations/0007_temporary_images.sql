CREATE TABLE "media_uses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"media_id" uuid NOT NULL,
	"post_id" uuid,
	"publication_id" uuid,
	"approval_id" uuid,
	CONSTRAINT "media_use_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "uses_post" UNIQUE("post_id","media_id"),
	CONSTRAINT "uses_delivery" UNIQUE("publication_id","media_id"),
	CONSTRAINT "uses_approval" UNIQUE("approval_id","media_id"),
	CONSTRAINT "media_use_environment" CHECK (environment in ('test','live') and version>0),
	CONSTRAINT "use_one_owner" CHECK (num_nonnulls(post_id,publication_id,approval_id)=1)
);
--> statement-breakpoint
CREATE TABLE "media_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"status" text NOT NULL,
	"mime_type" text NOT NULL,
	"bytes" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"sha256" text NOT NULL,
	"alt_text" text,
	"payload" "bytea",
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "media_scope_id" UNIQUE("workspace_id","environment","brand_id","id"),
	CONSTRAINT "media_environment" CHECK (environment in ('test','live') and version>0),
	CONSTRAINT "media_type" CHECK (mime_type in ('image/jpeg','image/png','image/webp') and bytes between 1 and 5242880 and width>0 and height>0 and width::bigint*height<=40000000 and (alt_text is null or length(alt_text)<=1000)),
	CONSTRAINT "media_integrity" CHECK (sha256 ~ '^[a-f0-9]{64}$' and ((status='ready' and payload is not null and octet_length(payload)=bytes and encode(sha256(payload),'hex')=sha256) or (status in ('reserved','deleted') and payload is null)))
);
--> statement-breakpoint
ALTER TABLE "subscription_allocations" DROP CONSTRAINT "allocation_valid";--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD COLUMN "reserved_bytes" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "media_uses" ADD CONSTRAINT "media_uses_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_uses" ADD CONSTRAINT "media_use_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_uses" ADD CONSTRAINT "use_asset_fk" FOREIGN KEY ("workspace_id","environment","brand_id","media_id") REFERENCES "public"."media_assets"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_uses" ADD CONSTRAINT "use_post_fk" FOREIGN KEY ("workspace_id","environment","brand_id","post_id") REFERENCES "public"."posts"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_uses" ADD CONSTRAINT "use_delivery_fk" FOREIGN KEY ("workspace_id","environment","brand_id","publication_id") REFERENCES "public"."publications"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_uses" ADD CONSTRAINT "use_approval_fk" FOREIGN KEY ("workspace_id","environment","brand_id","approval_id") REFERENCES "public"."approval_requests"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_brand_fk" FOREIGN KEY ("workspace_id","environment","brand_id") REFERENCES "public"."brands"("workspace_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uses_asset" ON "media_uses" USING btree ("media_id");--> statement-breakpoint
CREATE INDEX "media_collection" ON "media_assets" USING btree ("environment","expires_at") WHERE status<>'deleted';--> statement-breakpoint
ALTER TABLE "subscription_allocations" ADD CONSTRAINT "allocation_valid" CHECK (accounts>=0 and publications>=0 and storage_bytes>=0 and version>0 and bonus_micros>=0 and purchased_micros>=0 and active_accounts>=0 and occupied_bytes>=0 and reserved_bytes>=0 and used>=0 and reserved>=0);