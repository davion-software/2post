CREATE INDEX "execution_retention" ON "publication_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "event_retention" ON "public_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "delivery_retention" ON "webhook_deliveries" USING btree ("created_at") WHERE status in ('delivered','dead','cancelled');