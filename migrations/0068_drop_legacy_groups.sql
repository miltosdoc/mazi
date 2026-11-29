-- 0068_drop_legacy_groups
--
-- `groups` and `group_members` come from the first migration and belong to
-- the old polls feature. Nothing in the code reads or writes them and
-- shared/schema.ts does not define them, so a database built from the
-- migrations carried two tables and a column that a database built from the
-- schema did not. They are removed so both builds agree.

ALTER TABLE "polls" DROP COLUMN IF EXISTS "group_id";
DROP TABLE IF EXISTS "group_members";
DROP TABLE IF EXISTS "groups";
