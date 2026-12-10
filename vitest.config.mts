import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'src/**/*.test.ts',
      'apps/bitbucket/src/**/*.test.ts',
      'apps/site/src/**/*.test.ts',
    ],
  },
});
