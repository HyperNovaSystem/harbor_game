import { defineConfig } from 'vitest/config'

// `npm run balance`: the day-by-day read-out in scripts/balance.ts.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['scripts/balance.ts'],
  },
})
