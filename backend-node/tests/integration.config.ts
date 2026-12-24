import 'dotenv/config';
import { defineConfig } from 'vitest/config';

// A reset in one suite can conflict with serializable transactions in another
// even when their tenant IDs differ. Only parallelize files across databases.
export default defineConfig({
  test: {
    maxWorkers: process.env.TEST_SECOND_DATABASE ? 2 : 1,
    setupFiles: ['./tests/worker-database.ts'],
  },
});
