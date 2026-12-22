CREATE UNIQUE INDEX "incident_ack" ON "audit_events" USING btree ("environment","action","resource_id") WHERE channel='operator' and action in ('ack_early_dispatch','ack_missed');--> statement-breakpoint
CREATE INDEX "attempt_recent_dispatch" ON "publication_attempts" USING btree ("environment","dispatch_started_at") WHERE dispatch_started_at is not null;--> statement-breakpoint
CREATE INDEX "attempt_early" ON "publication_attempts" USING btree ("environment","dispatch_started_at") WHERE dispatch_started_at<scheduled_for;--> statement-breakpoint
CREATE INDEX "attempt_recent_success" ON "publication_attempts" USING btree ("environment","finished_at") WHERE outcome='published';--> statement-breakpoint
CREATE INDEX "execution_missed" ON "publication_events" USING btree ("environment","created_at") WHERE event_type='publication.missed';--> statement-breakpoint
CREATE INDEX "publication_observation" ON "publications" USING btree ("environment","created_at");