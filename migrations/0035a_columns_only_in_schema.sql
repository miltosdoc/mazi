-- 0035a_columns_only_in_schema
--
-- Nine columns and one table were added to shared/schema.ts over time and
-- reached the live database through `drizzle-kit push`, never through a
-- migration. A database built from the migrations alone therefore lacked
-- them, and 0036 (which alters one of them) failed on it. This file creates
-- them where they are missing, so the migrations by themselves build the
-- whole schema. Every statement is a no-op on a database that already has
-- the object.

ALTER TABLE "communities" ADD COLUMN IF NOT EXISTS "synthesis_mode" text DEFAULT 'ai';
ALTER TABLE "communities" ADD COLUMN IF NOT EXISTS "amendment_inclusion_threshold" numeric DEFAULT '0.6';
ALTER TABLE "communities" ADD COLUMN IF NOT EXISTS "author_review_hours" integer DEFAULT 72;
ALTER TABLE "communities" ADD COLUMN IF NOT EXISTS "community_signal_hours" integer DEFAULT 48;
ALTER TABLE "communities" ADD COLUMN IF NOT EXISTS "voting_hours" integer DEFAULT 168;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "phase_deadline" timestamp;
ALTER TABLE "proposal_amendments" ADD COLUMN IF NOT EXISTS "parent_amendment_id" integer;
ALTER TABLE "polls" ADD COLUMN IF NOT EXISTS "community_id" integer;

CREATE TABLE IF NOT EXISTS "admin_actions" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL REFERENCES "users"("id"),
  "community_id" integer REFERENCES "communities"("id"),
  "action_type" text NOT NULL,
  "target_id" integer,
  "details" jsonb,
  "timestamp" timestamp DEFAULT now() NOT NULL
);

ALTER TABLE "proposal_media" ADD COLUMN IF NOT EXISTS "title" text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'polls_community_id_communities_id_fk') THEN
    ALTER TABLE "polls" ADD CONSTRAINT "polls_community_id_communities_id_fk"
      FOREIGN KEY ("community_id") REFERENCES "communities"("id") ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'proposal_amendments_parent_amendment_id_proposal_amendments_id_fk') THEN
    ALTER TABLE "proposal_amendments" ADD CONSTRAINT "proposal_amendments_parent_amendment_id_proposal_amendments_id_fk"
      FOREIGN KEY ("parent_amendment_id") REFERENCES "proposal_amendments"("id") ON DELETE CASCADE;
  END IF;
END $$;
