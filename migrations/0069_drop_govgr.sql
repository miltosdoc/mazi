-- 0069_drop_govgr
--
-- Mazi does not identify members through Gov.gr. The verification routes,
-- the Python service that read the signed declaration and the community
-- setting that asked for it are removed from the code; this removes what
-- they stored. On an AgoraX database this deletes verified names,
-- municipalities and the salted tax-number hashes, which is the point.

ALTER TABLE "users" DROP COLUMN IF EXISTS "govgr_verified";
ALTER TABLE "users" DROP COLUMN IF EXISTS "govgr_verified_at";
ALTER TABLE "users" DROP COLUMN IF EXISTS "govgr_voter_hash";
ALTER TABLE "users" DROP COLUMN IF EXISTS "govgr_doc_code_hash";
ALTER TABLE "users" DROP COLUMN IF EXISTS "govgr_first_name";
ALTER TABLE "users" DROP COLUMN IF EXISTS "govgr_last_name";
ALTER TABLE "users" DROP COLUMN IF EXISTS "govgr_municipality";
ALTER TABLE "users" DROP COLUMN IF EXISTS "govgr_postcode";

ALTER TABLE "communities" DROP COLUMN IF EXISTS "require_govgr_verification";
DELETE FROM "community_setting_votes" WHERE "setting_key" = 'requireGovgrVerification';

-- Ballots cast by uploading a signed declaration, from the old polls feature.
DROP TABLE IF EXISTS "ballot_votes";
