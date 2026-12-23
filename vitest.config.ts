import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // many tests run real git, slow on a busy machine
    testTimeout: 20_000,
    environment: 'node',
    include: ['src/**/*.test.ts']
  }
})
