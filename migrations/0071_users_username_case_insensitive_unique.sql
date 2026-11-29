-- 0071_users_username_case_insensitive_unique
--
-- Handles and addresses are looked up without regard to case (sign-in,
-- invitations, "is this taken?"), but the only uniqueness the database
-- enforced was exact-case. The application checked before writing, which two
-- simultaneous requests both pass: "Nikos" and "nikos" could then coexist and
-- nobody could tell them apart in a member list, and one address could own
-- two accounts.
--
-- These indexes make the database the rule; the application check stays as
-- the friendly message.

CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_unique ON users (lower(username));
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON users (lower(email));
