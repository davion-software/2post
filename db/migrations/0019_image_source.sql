ALTER TABLE "media_assets" ADD COLUMN "source_host" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "source_sha256" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_source" CHECK (num_nonnulls(source_host,source_sha256) in (0,2) and (source_host is null or (length(source_host) between 1 and 255 and source_sha256 ~ '^[a-f0-9]{64}$')));