ALTER TABLE "media_assets" ADD COLUMN "source_media_id" uuid;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "transform" jsonb;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_variant_source" FOREIGN KEY ("workspace_id","environment","brand_id","source_media_id") REFERENCES "public"."media_assets"("workspace_id","environment","brand_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_variants" ON "media_assets" USING btree ("source_media_id") WHERE source_media_id is not null and status<>'deleted';--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_variant" CHECK (num_nonnulls(source_media_id,transform) in (0,2) and source_media_id is distinct from id);