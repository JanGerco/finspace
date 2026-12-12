// The captured dataset: typed accessors over the JSON in `__fixtures__/`.
//
// Anything in the app that needs realistic market data in a test should import
// it from HERE rather than writing numbers by hand or calling the generator.
// Two reasons:
//
//   * hand-written data drifts from the shapes the models actually carry — a
//     Quote missing `oraclePrice` compiles fine in a literal and would not
//     survive a real feed,
//   * calling the generator inside a test means the test asserts against
//     whatever the generator does today, so a change to the price path silently
//     rewrites the expectation instead of failing it.
//
// The JSON is regenerated with `npm run fixtures:capture`, and
// `captured.test.ts` fails if the generator and the file have parted ways.

import type { Symbol } from '@shared/primitives'
import type { AccountState } from '@shared/models/account'
import type {
  Candle,
  FundingHistoryPoint,
  MarketSnapshot,
  OrderBook,
} from '@shared/models/market'
import { FIXTURE_CAPTURE_ADDRESS, FIXTURE_CAPTURE_AT } from './capture-instant'
import snapshotsJson from './__fixtures__/snapshots.json'
import orderbooksJson from './__fixtures__/orderbooks.json'
import candlesJson from './__fixtures__/candles.json'
import fundingJson from './__fixtures__/funding-history.json'
import accountJson from './__fixtures__/account.json'

export { FIXTURE_CAPTURE_ADDRESS, FIXTURE_CAPTURE_AT }

/** Keys the captured candle series are filed under: `${symbol}:${timeframe}`. */
export type CapturedSeriesKey = keyof typeof candlesJson.series

export const capturedSnapshots = snapshotsJson.snapshots as unknown as Record<
  Symbol,
  MarketSnapshot
>

export const capturedOrderBooks = orderbooksJson.books as unknown as Record<Symbol, OrderBook>

export const capturedCandles = candlesJson.series as unknown as Record<CapturedSeriesKey, Candle[]>

export const capturedFundingHistory = fundingJson.points as unknown as Record<
  Symbol,
  FundingHistoryPoint[]
>

export const capturedAccount = accountJson.state as unknown as AccountState

/** One snapshot, by symbol — the common case, spelled so a test reads as
 *  English rather than as a subscript. */
export function capturedSnapshot(symbol: Symbol): MarketSnapshot {
  return capturedSnapshots[symbol]
}

export function capturedOrderBook(symbol: Symbol): OrderBook {
  return capturedOrderBooks[symbol]
}
