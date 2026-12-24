ALTER TABLE "media_assets" ADD COLUMN "saved_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "tags" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "media_cursor" ON "media_assets" USING btree ("brand_id",date_trunc('milliseconds', "created_at" at time zone 'UTC'),"id") WHERE status='ready';--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_library" CHECK ((name is null or length(name) between 1 and 120) and cardinality(tags)<=20 and (status='ready' or (saved_at is null and name is null and tags='{}')));