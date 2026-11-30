import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'recon/src/**/*.test.ts', 'recon-bitbucket/src/**/*.test.ts'],
  },
});
