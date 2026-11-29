-- 0072_drop_first_generation_polls
--
-- The first poll system (polls with options, rankings and comments, where a
-- vote was stored next to the voter's id) has had no way in for a long time:
-- no route creates or reads one and the client redirects its old addresses.
-- Votes are proposals with a ballot; opinion polls are the polling module
-- (survey_polls and its tables), which this does not touch.
--
-- Dropping the eight tables removes dead structure and, with it, the only
-- place where a choice could sit beside a member's identity.
--
-- Children first. On an installation that still holds rows in these tables,
-- export them before applying this.

DROP TABLE IF EXISTS "poll_user_responses";
--> statement-breakpoint
DROP TABLE IF EXISTS "poll_answers";
--> statement-breakpoint
DROP TABLE IF EXISTS "poll_questions";
--> statement-breakpoint
DROP TABLE IF EXISTS "poll_notifications";
--> statement-breakpoint
DROP TABLE IF EXISTS "comments";
--> statement-breakpoint
DROP TABLE IF EXISTS "votes";
--> statement-breakpoint
DROP TABLE IF EXISTS "poll_options";
--> statement-breakpoint
DROP TABLE IF EXISTS "polls";
