// Capture the fixture venue at a fixed instant, as JSON on disk.
//
//   npm run fixtures:capture
//
// Why a file at all, when `series.ts` can produce these values on demand?
// Because a golden file is the only thing that makes a change to the generator
// VISIBLE. Regenerate, and the diff is the change; if that diff was not
// intended, the change was a bug. It also gives every other layer — renderer
// tests, IPC tests, a future agent-loop test — one realistic dataset to work
// against without importing the provider or inventing numbers by hand.
//
// The instant is pinned in `FIXTURE_CAPTURE_AT`. Never capture at `Date.now()`:
// the whole point is that re-running this on a different day produces the same
// bytes.
//
// It runs under vite-node with vitest's config, because that config is where
// the `@shared` alias lives — electron-vite defines the alias three times, once
// per bundle, and none of those bundles is a plain node script.

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FixtureAccountProvider, FixtureMarketDataProvider } from '../src/main/providers/fixture'
import {
  FIXTURE_CAPTURE_ADDRESS,
  FIXTURE_CAPTURE_AT,
} from '../src/main/providers/fixture/capture-instant'
import type { Symbol } from '../src/shared/primitives'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = resolve(HERE, '../src/main/providers/fixture/__fixtures__')

const now = (): number => FIXTURE_CAPTURE_AT
const market = new FixtureMarketDataProvider({ now })
const account = new FixtureAccountProvider({ now })

const SYMBOLS: Symbol[] = ['BTC', 'ETH', 'SOL']

function write(name: string, value: unknown): void {
  // Trailing newline and two-space indent so the file reads as a diff rather
  // than as one enormous line the next time it changes.
  writeFileSync(resolve(OUT, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  console.log(`wrote ${name}`)
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true })

  write('snapshots.json', {
    capturedAt: FIXTURE_CAPTURE_AT,
    snapshots: Object.fromEntries(
      await Promise.all(SYMBOLS.map(async (s) => [s, await market.getMarketSnapshot(s)])),
    ),
  })

  write('orderbooks.json', {
    capturedAt: FIXTURE_CAPTURE_AT,
    books: Object.fromEntries(
      await Promise.all(SYMBOLS.map(async (s) => [s, await market.getOrderBook(s)])),
    ),
  })

  // Two timeframes, not six: enough to prove the series agrees across scales
  // without committing a megabyte of bars nobody reads.
  write('candles.json', {
    capturedAt: FIXTURE_CAPTURE_AT,
    series: {
      'BTC:15m': await market.getCandles('BTC', '15m', { limit: 200 }),
      'ETH:1h': await market.getCandles('ETH', '1h', { limit: 120 }),
      'SOL:1m': await market.getCandles('SOL', '1m', { limit: 60 }),
    },
  })

  write('funding-history.json', {
    capturedAt: FIXTURE_CAPTURE_AT,
    lookbackMs: 7 * 24 * 3_600_000,
    points: Object.fromEntries(
      await Promise.all(
        SYMBOLS.map(async (s) => [s, await market.getFundingHistory(s, 7 * 24 * 3_600_000)]),
      ),
    ),
  })

  write('account.json', {
    capturedAt: FIXTURE_CAPTURE_AT,
    address: FIXTURE_CAPTURE_ADDRESS,
    state: await account.getAccountState(FIXTURE_CAPTURE_ADDRESS),
  })

  market.dispose()
}

await main()
