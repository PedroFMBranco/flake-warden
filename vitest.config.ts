import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['demo/test/**/*.test.ts'],
    exclude: process.env.DEMO_INCLUDE_PENDING ? [] : ['demo/test/refunds.test.ts'],
  },
});
