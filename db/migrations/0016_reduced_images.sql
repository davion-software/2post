ALTER TABLE "media_assets" ADD COLUMN "original_width" integer;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "original_height" integer;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "reduced_payload" "bytea";--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "reduced_bytes" integer;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "reduced_width" integer;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "reduced_height" integer;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "reduced_sha256" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_original" CHECK (num_nonnulls(original_width,original_height) in (0,2) and (original_width is null or (original_width>=width and original_height>=height)));--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_reduced" CHECK (num_nonnulls(reduced_payload,reduced_bytes,reduced_width,reduced_height,reduced_sha256)=0 or (num_nonnulls(reduced_payload,reduced_bytes,reduced_width,reduced_height,reduced_sha256)=5 and status='ready' and reduced_bytes>0 and reduced_bytes<bytes and octet_length(reduced_payload)=reduced_bytes and reduced_width between 1 and width and reduced_height between 1 and height and encode(sha256(reduced_payload),'hex')=reduced_sha256));