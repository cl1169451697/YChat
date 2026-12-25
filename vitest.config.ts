import { defineConfig } from 'vitest/config'
import { alias } from './aliases.ts'

export default defineConfig({
  resolve: { alias },
  // Disk WAL/fsync and real process-group fixtures compete for the same
  // machine. Bound concurrency without weakening test or stop deadlines.
  test: { environment: 'node', maxWorkers: 1, testTimeout: 30_000, include: ['tests/**/*.{spec,test}.{ts,tsx}'] },
})
