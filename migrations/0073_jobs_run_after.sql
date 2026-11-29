-- 0073_jobs_run_after
--
-- When a job may next be picked up. A failed job is retried after a growing
-- delay instead of on the very next poll, which hammered whatever had just
-- failed (a mail server, an AI provider) three times within seconds and then
-- gave up.
--
-- The claim query reads pending jobs that are due; this index serves it.

ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "run_after" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jobs_status_run_after_idx" ON "jobs" ("status", "run_after");
