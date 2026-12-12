// Config for the live end-to-end run, used as `vite-node -c e2e/vite.config.ts`.
//
// Same reason `scripts/capture-fixtures.ts` borrows vitest's config: the
// `@shared` alias lives in a bundler config, and electron-vite defines it three
// times, once per bundle, none of which is a plain node script.
//
// The two extra aliases are the whole headless trick. `electron` and
// `electron-log/main` are the only imports in `src/main/**` that require an
// Electron process to exist; pointing them at the stubs in this folder lets the
// real IPC handlers, the real provider hub and the real agent loop load
// unmodified under node. Nothing else is substituted.
//
// Both use an anchored regex rather than a bare string. Vite's string aliases
// are PREFIX replacements, so `'electron'` would also rewrite
// `electron-log/main` — into a path that does not exist, with an error that
// blames the wrong module.

/// <reference types="vitest/config" />
// The reference above is what types the `test` block: vitest no longer adds it
// to vite's own config type just by being installed.

import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  // The root vitest config's `include` is `src/**`, deliberately: the harness is
  // a live run, not a suite, and `npm test` must not spend model turns. The one
  // thing in here that IS a pure function with a real invariant — `deadline` —
  // gets its test run through this config instead:
  //
  //   npx vitest run -c e2e/vite.config.ts
  test: {
    include: ['e2e/**/*.test.ts'],
  },
  resolve: {
    alias: [
      { find: /^electron$/, replacement: resolve('e2e/electron-stub.ts') },
      { find: /^electron-log\/main$/, replacement: resolve('e2e/electron-log-stub.ts') },
      { find: /^@shared\//, replacement: `${resolve('src/shared')}/` },
    ],
  },
})
