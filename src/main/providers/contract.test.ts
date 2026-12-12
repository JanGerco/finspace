// One suite, both venues: the `MarketDataProvider` contract itself.
//
// `source.ts` makes a strong claim — that because the fixture venue implements
// the same interface as Hyperliquid, "works on fixtures is real evidence about
// the live path". `getCandles` was a live counter-example. The fixture provider
// returned exactly `limit` bars and had a passing test saying so; Hyperliquid
// returned `limit + 1`; and no suite in the repo was in a position to notice,
// because each provider was only ever tested against itself. Two conforming
// implementations and no shared conformance test is how that happens.
//
// So the assertions below are written ONCE and run against both providers. They
// are deliberately about the interface and nothing else: bar counts, ordering,
// which end of a series survives a trim, the rounding and clock rules on
// `OrderBook`. Nothing here asserts a price, a spread or a volume — those are
// each venue's own business, and pinning them would turn this file into a
// duplicate of the two provider suites that already exist.
//
// Both providers are driven offline. Hyperliquid runs against `test/venue-stub`,
// which reproduces the venue's inclusive-window and future-clock behaviour
// rather than replaying a recording; see that file for why a recording could
// not have caught this.

import { describe, expect, it } from 'vitest'
import { TIMEFRAME_MS } from '@shared/models/market'
import { asSymbol, type Timeframe } from '@shared/primitives'
import type { MarketDataProvider } from './types'
import { FixtureMarketDataProvider } from './fixture'
import { HyperliquidMarketDataProvider } from './hyperliquid/marketData'
import { stubVenueRest } from './test/venue-stub'

const NOW = 1_700_000_000_000
const TF: Timeframe = '15m'
const SPAN = TIMEFRAME_MS[TF]

/** Each implementation of the interface, named. Adding a venue means adding a
 *  line here — which is the point of the file. */
const PROVIDERS: [name: string, build: () => MarketDataProvider][] = [
  ['fixture', () => new FixtureMarketDataProvider({ now: () => NOW })],
  [
    'hyperliquid',
    () =>
      new HyperliquidMarketDataProvider({ rest: stubVenueRest({ now: NOW }), now: () => NOW }),
  ],
]

describe.each(PROVIDERS)('MarketDataProvider contract — %s', (_name, build) => {
  describe('getCandles', () => {
    it('returns exactly `limit` bars', async () => {
      // The one that shipped broken. A provider that converts `limit` into a
      // time window and forgets to trim fails here by exactly one bar.
      expect(await build().getCandles(asSymbol('BTC'), TF, { limit: 120 })).toHaveLength(120)
    })

    it('returns bars ascending by open time, one span apart, with no gaps', async () => {
      const candles = await build().getCandles(asSymbol('BTC'), TF, { limit: 40 })

      const times = candles.map((c) => c.time)
      expect(times).toEqual([...times].sort((a, b) => a - b))
      expect(new Set(times).size).toBe(times.length)
      for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBe(SPAN)
    })

    it('ends on the bar containing the current instant', async () => {
      const candles = await build().getCandles(asSymbol('BTC'), TF, { limit: 10 })

      // The newest bar is the one a chart is looking at, so it is the end a trim
      // must never eat. Half-open bar included: a chart that waits for the close
      // is a chart that lags a timeframe behind the tape.
      expect(candles.at(-1)!.time).toBe(Math.floor(NOW / SPAN) * SPAN)
    })

    it('honours `endTime` as the end of the series', async () => {
      const endTime = NOW - 30 * SPAN
      const candles = await build().getCandles(asSymbol('BTC'), TF, { limit: 10, endTime })

      // `endTime` alone still means "the last N bars", just ending elsewhere —
      // it does not turn the request into a range and does not release `limit`.
      expect(candles).toHaveLength(10)
      expect(candles.at(-1)!.time).toBe(Math.floor(endTime / SPAN) * SPAN)
    })

    it('ignores `limit` once `startTime` names a range', async () => {
      const candles = await build().getCandles(asSymbol('BTC'), TF, {
        limit: 5,
        startTime: NOW - 50 * SPAN,
      })

      // 50 spans, both ends inclusive, is 51 bars. Trimming to 5 here would
      // silently drop history the caller explicitly asked for — which is why
      // `CandleOptions` documents `limit` as ignored in this case.
      expect(candles).toHaveLength(51)
    })

    it('returns bars whose high bounds the low and the close', async () => {
      for (const bar of await build().getCandles(asSymbol('BTC'), TF, { limit: 20 })) {
        expect(bar.high).toBeGreaterThanOrEqual(bar.low)
        expect(bar.high).toBeGreaterThanOrEqual(bar.close)
        expect(bar.low).toBeLessThanOrEqual(bar.close)
      }
    })
  })

  describe('getOrderBook', () => {
    it('rounds spreadBps to 2dp', async () => {
      const book = await build().getOrderBook(asSymbol('BTC'))

      // Live Hyperliquid published 0.12676600896235685 where the fixture venue
      // published 0.13. Only a `.toFixed(2)` in the order-book window kept that
      // from being visible; every other reader of the model saw the difference.
      expect(book.spreadBps).toBe(Math.round(book.spreadBps * 100) / 100)
    })

    it('never stamps the book in the future', async () => {
      // The stub venue's clock is deliberately 0.8s ahead, as the real one was.
      // A `ts` past `now` makes every age calculation negative.
      expect((await build().getOrderBook(asSymbol('BTC'))).ts).toBeLessThanOrEqual(NOW)
    })
  })
})
