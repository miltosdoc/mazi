/**
 * Runs before every test file.
 *
 * Most tests need no database, but many import a module that imports the
 * client, and the client refuses to load without DATABASE_URL. Without one,
 * this points the client at an address nothing listens on (the pool only
 * connects on first query) and raises a flag that the tests which do query
 * use to skip themselves: see tests/helpers/database.ts.
 */
if (!process.env.DATABASE_URL) {
  process.env.MAZI_TESTS_WITHOUT_DATABASE = '1';
  process.env.DATABASE_URL = 'postgres://unused@127.0.0.1:1/unused';
}
