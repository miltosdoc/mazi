/** True when the test run has a real database behind DATABASE_URL (see tests/setup-env.ts). */
export const hasDatabase = !process.env.MAZI_TESTS_WITHOUT_DATABASE;
