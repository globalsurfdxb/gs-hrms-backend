import { defineConfig } from 'vitest/config';

// E2E tests: test/**/*.e2e-spec.ts — the real app over HTTP against the local/CI Postgres (seeded).
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    setupFiles: ['test/setup-env.ts'],
    fileParallelism: false,
    // Each test drives the real app and database; some build several cases end to end (e.g. three accepted offers
    // in test/onboarding/joining-form.e2e-spec.ts) and pass 5 s, the default, on a slower machine.
    testTimeout: 15_000,
  },
});
