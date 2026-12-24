// Vitest reuses pool IDs (1..maxWorkers) as files finish. Route each fork
// before the test modules create their Prisma clients.
const { TEST_DATABASE_URL, TEST_SECOND_DATABASE, VITEST_POOL_ID } = process.env;
if (!TEST_DATABASE_URL) throw new Error('Dedicated TEST_DATABASE_URL required');
const url = new URL(TEST_DATABASE_URL);
if (!url.pathname.endsWith('_test')) throw new Error('Dedicated TEST_DATABASE_URL required');
if (TEST_SECOND_DATABASE) {
  if (!/^[a-z][a-z0-9_]*_test$/.test(TEST_SECOND_DATABASE) || TEST_SECOND_DATABASE.length > 63 ||
      TEST_SECOND_DATABASE === decodeURIComponent(url.pathname.slice(1))) {
    throw new Error('TEST_SECOND_DATABASE must name a different database ending in _test');
  }
}
if (VITEST_POOL_ID === '2' && TEST_SECOND_DATABASE) {
  url.pathname = '/' + TEST_SECOND_DATABASE;
} else if (VITEST_POOL_ID !== '1') {
  throw new Error('Each integration worker requires its own test database');
}
process.env.TEST_DATABASE_URL = process.env.DATABASE_URL = url.href;
