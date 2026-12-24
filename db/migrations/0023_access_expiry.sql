ALTER TABLE "social_credentials" ADD COLUMN "access_ends_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "social_credentials" ADD COLUMN "expiry_warned_at" timestamp (3) with time zone;--> statement-breakpoint
-- La fila se crea con cada consentimiento, así que su fecha inicia el plazo de la red.
UPDATE "social_credentials" c SET "access_ends_at"=c."created_at"+case a."network" when 'linkedin' then interval '60 days' else interval '14 days' end FROM "social_accounts" a WHERE a."id"=c."social_account_id" AND a."network" IN ('linkedin','bluesky');
