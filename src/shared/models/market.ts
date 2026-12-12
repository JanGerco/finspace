// Normalized market models — FinSpace's own vocabulary for market data.
//
// Nothing in this file may be named after, or shaped by, a venue's wire format.
// A provider's job is to translate INTO these types; the translation lives in
// that provider's `normalizers.ts` and nowhere else. If a field here needed a
// comment explaining "this is Hyperliquid's X", it is the wrong field.
//
// Every number is a number. Venues that ship decimal strings parse at their
// normalizer boundary, so no consumer ever writes `Number(quote.price)`.

import type { Millis, Symbol, Timeframe, Venue } from '../primitives'

/** Aggressor side of a print. Distinct from `Side` in primitives, which is the
 *  direction of a *position* — a trade is buy/sell, a position is long/short. */
export type TradeSide = 'buy' | 'sell'

/** Price snapshot for one instrument. Prices are in the quote currency (USD). */
export interface Quote {
  symbol: Symbol
  venue: Venue
  /** Mid price — what a window shows as "the price". */
  price: number
  /** Venue mark price: what PnL and liquidations are computed against. */
  markPrice: number
  /** Oracle/index price. Diverges from mark when the perp trades at a premium. */
  oraclePrice: number
  /** Price 24h ago; `change24h` is derived from it so windows need not subtract. */
  prevDayPrice: number
  change24h: number
  /** Fractional, not percent: 0.0123 is +1.23%. */
  changePct24h: number
  volume24hUsd: number
  volume24hBase: number
  ts: Millis
}

/** One OHLCV bar. `time` is the bar's OPEN time — charting libraries key on it,
 *  and mixing open/close time silently shifts every series by one bar. */
export interface Candle {
  time: Millis
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface FundingData {
  symbol: Symbol
  venue: Venue
  /** Rate for ONE funding interval, fractional. 0.0000125 = 0.00125% per interval. */
  rate: number
  /** Hours per interval. Hyperliquid pays hourly, most CEXs 8-hourly — a raw
   *  rate is meaningless without it, and comparing venues requires it. */
  intervalHours: number
  /** `rate` extrapolated to a year, fractional. The number traders actually read. */
  annualizedRate: number
  /** Mark-vs-oracle premium driving the rate, fractional. Null where unpublished. */
  premium: number | null
  ts: Millis
}

/** One historical funding payment. Sparse by nature — a venue emits these only
 *  at interval boundaries, so treat a gap as "no data", never as zero. */
export interface FundingHistoryPoint {
  time: Millis
  rate: number
}

export interface OpenInterestData {
  symbol: Symbol
  venue: Venue
  /** Base units (BTC, ETH, SOL). */
  openInterest: number
  /** Valued at the mark price. */
  openInterestUsd: number
  ts: Millis
}

export interface OrderBookLevel {
  price: number
  size: number
  /** Resting orders at this level where the venue reports it; null where not. */
  orders: number | null
}

export interface OrderBook {
  symbol: Symbol
  venue: Venue
  /** Best bid first, descending. */
  bids: OrderBookLevel[]
  /** Best ask first, ascending. */
  asks: OrderBookLevel[]
  /** Book mid — best bid/ask midpoint, which can differ from `Quote.price`. */
  mid: number
  spread: number
  /** Rounded to 2dp by every provider. Both venues used to agree by accident —
   *  one rounded, the other did not, and the renderer's `.toFixed(2)` hid it. */
  spreadBps: number
  /** The venue's clock where it publishes one, but never later than the
   *  provider's own `now`: a book stamped in the future makes `now - ts` age
   *  negative. */
  ts: Millis
}

export interface Trade {
  symbol: Symbol
  venue: Venue
  price: number
  size: number
  side: TradeSide
  /** Venue-unique id, for dedupe across a reconnect replay. */
  id: string
  ts: Millis
}

/** Quote + funding + open interest for one symbol.
 *
 *  Venues publish these three together in a single message, and the market-stats
 *  and derivatives windows both want the whole set — so this, not three separate
 *  feeds, is the unit the subscription registry caches. Three feeds would triple
 *  the upstream traffic for identical bytes. */
export interface MarketSnapshot {
  symbol: Symbol
  venue: Venue
  quote: Quote
  funding: FundingData
  openInterest: OpenInterestData
}

/** Returned by every `subscribe*` on a provider. Idempotent: unsubscribing
 *  twice is a no-op, not an error. */
export interface Subscription {
  unsubscribe(): void
}

/** Bar duration per timeframe. Venue-independent arithmetic — how far back
 *  `limit` bars reach, how stale a bar is — so it lives with the models rather
 *  than in any one provider. */
export const TIMEFRAME_MS: Record<Timeframe, Millis> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
}

export interface CandleOptions {
  /** Bars counting back from `endTime` (default: now). A provider returns
   *  EXACTLY this many when it has them — not "about this many", and not
   *  whatever a time window sized from it happens to contain. Ignored when
   *  `startTime` is given, because that names a range instead. */
  limit?: number
  startTime?: Millis
  endTime?: Millis
}
