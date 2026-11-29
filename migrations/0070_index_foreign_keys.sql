-- 0070_index_foreign_keys
--
-- PostgreSQL does not index the referencing side of a foreign key. 85 such
-- columns had no index, among them proposals.community_id,
-- proposals.author_id, community_members.user_id and
-- proposal_amendments.proposal_id. Listing a community's proposals or a
-- member's communities read the whole table, and deleting a user or a
-- community scanned every table that points at it. Harmless at a few
-- hundred rows; not at a few hundred thousand.
--
-- One plain index per column, plus the two composite ones the listing
-- queries filter and sort by.

CREATE INDEX IF NOT EXISTS "account_activity_user_id_idx" ON "account_activity" ("user_id");
CREATE INDEX IF NOT EXISTS "admin_actions_community_id_idx" ON "admin_actions" ("community_id");
CREATE INDEX IF NOT EXISTS "admin_actions_user_id_idx" ON "admin_actions" ("user_id");
CREATE INDEX IF NOT EXISTS "amendment_comments_author_id_idx" ON "amendment_comments" ("author_id");
CREATE INDEX IF NOT EXISTS "amendment_rejection_votes_user_id_idx" ON "amendment_rejection_votes" ("user_id");
CREATE INDEX IF NOT EXISTS "blind_sig_issuance_user_id_idx" ON "blind_sig_issuance" ("user_id");
CREATE INDEX IF NOT EXISTS "comments_poll_id_idx" ON "comments" ("poll_id");
CREATE INDEX IF NOT EXISTS "comments_user_id_idx" ON "comments" ("user_id");
CREATE INDEX IF NOT EXISTS "communities_creator_id_idx" ON "communities" ("creator_id");
CREATE INDEX IF NOT EXISTS "community_discord_set_by_user_id_idx" ON "community_discord" ("set_by_user_id");
CREATE INDEX IF NOT EXISTS "community_invites_created_by_user_id_idx" ON "community_invites" ("created_by_user_id");
CREATE INDEX IF NOT EXISTS "community_invites_invited_user_id_idx" ON "community_invites" ("invited_user_id");
CREATE INDEX IF NOT EXISTS "community_join_requests_decided_by_user_id_idx" ON "community_join_requests" ("decided_by_user_id");
CREATE INDEX IF NOT EXISTS "community_join_requests_user_id_idx" ON "community_join_requests" ("user_id");
CREATE INDEX IF NOT EXISTS "community_media_pinned_by_idx" ON "community_media" ("pinned_by");
CREATE INDEX IF NOT EXISTS "community_media_uploader_id_idx" ON "community_media" ("uploader_id");
CREATE INDEX IF NOT EXISTS "community_meetings_created_by_idx" ON "community_meetings" ("created_by");
CREATE INDEX IF NOT EXISTS "community_meetings_room_id_idx" ON "community_meetings" ("room_id");
CREATE INDEX IF NOT EXISTS "community_members_user_id_idx" ON "community_members" ("user_id");
CREATE INDEX IF NOT EXISTS "community_post_flags_user_id_idx" ON "community_post_flags" ("user_id");
CREATE INDEX IF NOT EXISTS "community_post_votes_user_id_idx" ON "community_post_votes" ("user_id");
CREATE INDEX IF NOT EXISTS "community_posts_author_id_idx" ON "community_posts" ("author_id");
CREATE INDEX IF NOT EXISTS "community_posts_hidden_by_idx" ON "community_posts" ("hidden_by");
CREATE INDEX IF NOT EXISTS "community_posts_promoted_proposal_id_idx" ON "community_posts" ("promoted_proposal_id");
CREATE INDEX IF NOT EXISTS "community_removal_ballots_user_id_idx" ON "community_removal_ballots" ("user_id");
CREATE INDEX IF NOT EXISTS "community_removal_votes_opened_by_user_id_idx" ON "community_removal_votes" ("opened_by_user_id");
CREATE INDEX IF NOT EXISTS "community_removal_votes_target_user_id_idx" ON "community_removal_votes" ("target_user_id");
CREATE INDEX IF NOT EXISTS "community_removals_lifted_by_user_id_idx" ON "community_removals" ("lifted_by_user_id");
CREATE INDEX IF NOT EXISTS "community_removals_removed_by_user_id_idx" ON "community_removals" ("removed_by_user_id");
CREATE INDEX IF NOT EXISTS "community_removals_user_id_idx" ON "community_removals" ("user_id");
CREATE INDEX IF NOT EXISTS "community_removals_vote_id_idx" ON "community_removals" ("vote_id");
CREATE INDEX IF NOT EXISTS "community_setting_votes_user_id_idx" ON "community_setting_votes" ("user_id");
CREATE INDEX IF NOT EXISTS "content_notice_emails_recipient_user_id_idx" ON "content_notice_emails" ("recipient_user_id");
CREATE INDEX IF NOT EXISTS "content_notice_events_actor_user_id_idx" ON "content_notice_events" ("actor_user_id");
CREATE INDEX IF NOT EXISTS "content_notices_affected_user_id_idx" ON "content_notices" ("affected_user_id");
CREATE INDEX IF NOT EXISTS "content_notices_reviewed_by_idx" ON "content_notices" ("reviewed_by");
CREATE INDEX IF NOT EXISTS "debate_arguments_author_id_idx" ON "debate_arguments" ("author_id");
CREATE INDEX IF NOT EXISTS "debate_arguments_proposal_id_idx" ON "debate_arguments" ("proposal_id");
CREATE INDEX IF NOT EXISTS "debate_threads_author_id_idx" ON "debate_threads" ("author_id");
CREATE INDEX IF NOT EXISTS "debate_votes_user_id_idx" ON "debate_votes" ("user_id");
CREATE INDEX IF NOT EXISTS "democracy_achievements_community_id_idx" ON "democracy_achievements" ("community_id");
CREATE INDEX IF NOT EXISTS "democracy_achievements_created_by_idx" ON "democracy_achievements" ("created_by");
CREATE INDEX IF NOT EXISTS "democracy_achievements_proposal_id_idx" ON "democracy_achievements" ("proposal_id");
CREATE INDEX IF NOT EXISTS "erasure_requests_processed_by_idx" ON "erasure_requests" ("processed_by");
CREATE INDEX IF NOT EXISTS "erasure_requests_user_id_idx" ON "erasure_requests" ("user_id");
CREATE INDEX IF NOT EXISTS "livekit_rooms_created_by_id_idx" ON "livekit_rooms" ("created_by_id");
CREATE INDEX IF NOT EXISTS "meeting_rsvps_user_id_idx" ON "meeting_rsvps" ("user_id");
CREATE INDEX IF NOT EXISTS "module_items_question_bank_id_idx" ON "module_items" ("question_bank_id");
CREATE INDEX IF NOT EXISTS "newsletter_subscribers_user_id_idx" ON "newsletter_subscribers" ("user_id");
CREATE INDEX IF NOT EXISTS "password_reset_tokens_issued_by_id_idx" ON "password_reset_tokens" ("issued_by_id");
CREATE INDEX IF NOT EXISTS "platform_settings_last_changed_by_idx" ON "platform_settings" ("last_changed_by");
CREATE INDEX IF NOT EXISTS "poll_answers_question_id_idx" ON "poll_answers" ("question_id");
CREATE INDEX IF NOT EXISTS "poll_notifications_poll_id_idx" ON "poll_notifications" ("poll_id");
CREATE INDEX IF NOT EXISTS "poll_options_poll_id_idx" ON "poll_options" ("poll_id");
CREATE INDEX IF NOT EXISTS "poll_questions_poll_id_idx" ON "poll_questions" ("poll_id");
CREATE INDEX IF NOT EXISTS "poll_user_responses_answer_id_idx" ON "poll_user_responses" ("answer_id");
CREATE INDEX IF NOT EXISTS "poll_user_responses_poll_id_idx" ON "poll_user_responses" ("poll_id");
CREATE INDEX IF NOT EXISTS "poll_user_responses_question_id_idx" ON "poll_user_responses" ("question_id");
CREATE INDEX IF NOT EXISTS "poll_user_responses_user_id_idx" ON "poll_user_responses" ("user_id");
CREATE INDEX IF NOT EXISTS "polls_community_id_idx" ON "polls" ("community_id");
CREATE INDEX IF NOT EXISTS "polls_creator_id_idx" ON "polls" ("creator_id");
CREATE INDEX IF NOT EXISTS "proposal_amendments_author_id_idx" ON "proposal_amendments" ("author_id");
CREATE INDEX IF NOT EXISTS "proposal_amendments_parent_amendment_id_idx" ON "proposal_amendments" ("parent_amendment_id");
CREATE INDEX IF NOT EXISTS "proposal_amendments_proposal_id_idx" ON "proposal_amendments" ("proposal_id");
CREATE INDEX IF NOT EXISTS "proposal_media_uploader_id_idx" ON "proposal_media" ("uploader_id");
CREATE INDEX IF NOT EXISTS "proposal_option_suggestions_nominee_user_id_idx" ON "proposal_option_suggestions" ("nominee_user_id");
CREATE INDEX IF NOT EXISTS "proposal_option_suggestions_removed_by_idx" ON "proposal_option_suggestions" ("removed_by");
CREATE INDEX IF NOT EXISTS "proposal_option_suggestions_user_id_idx" ON "proposal_option_suggestions" ("user_id");
CREATE INDEX IF NOT EXISTS "proposal_support_user_id_idx" ON "proposal_support" ("user_id");
CREATE INDEX IF NOT EXISTS "proposal_votes_superseded_by_id_idx" ON "proposal_votes" ("superseded_by_id");
CREATE INDEX IF NOT EXISTS "proposals_author_id_idx" ON "proposals" ("author_id");
CREATE INDEX IF NOT EXISTS "proposals_community_id_idx" ON "proposals" ("community_id");
CREATE INDEX IF NOT EXISTS "sortition_bodies_community_id_idx" ON "sortition_bodies" ("community_id");
CREATE INDEX IF NOT EXISTS "sortition_bodies_proposal_id_idx" ON "sortition_bodies" ("proposal_id");
CREATE INDEX IF NOT EXISTS "sortition_members_user_id_idx" ON "sortition_members" ("user_id");
CREATE INDEX IF NOT EXISTS "sortition_notifications_community_id_idx" ON "sortition_notifications" ("community_id");
CREATE INDEX IF NOT EXISTS "sortition_notifications_proposal_id_idx" ON "sortition_notifications" ("proposal_id");
CREATE INDEX IF NOT EXISTS "sortition_notifications_sortition_body_id_idx" ON "sortition_notifications" ("sortition_body_id");
CREATE INDEX IF NOT EXISTS "survey_items_question_bank_id_idx" ON "survey_items" ("question_bank_id");
CREATE INDEX IF NOT EXISTS "survey_polls_community_id_idx" ON "survey_polls" ("community_id");
CREATE INDEX IF NOT EXISTS "survey_polls_creator_id_idx" ON "survey_polls" ("creator_id");
CREATE INDEX IF NOT EXISTS "survey_responses_panelist_id_idx" ON "survey_responses" ("panelist_id");
CREATE INDEX IF NOT EXISTS "votes_option_id_idx" ON "votes" ("option_id");
CREATE INDEX IF NOT EXISTS "votes_poll_id_idx" ON "votes" ("poll_id");
CREATE INDEX IF NOT EXISTS "votes_user_id_idx" ON "votes" ("user_id");

CREATE INDEX IF NOT EXISTS "proposals_community_status_idx" ON "proposals" ("community_id", "status");
CREATE INDEX IF NOT EXISTS "proposals_status_created_idx" ON "proposals" ("status", "created_at");

-- One row per periodic job, so that with several server instances each
-- sweep still runs once per interval (see server/utils/sweep-claim.ts).
CREATE TABLE IF NOT EXISTS "scheduled_sweeps" (
  "name" text PRIMARY KEY NOT NULL,
  "last_run_at" timestamp DEFAULT now() NOT NULL
);
