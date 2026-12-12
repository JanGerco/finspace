// Hyperliquid wire format → FinSpace normalized models.
//
// The translation layer, and the outer edge of the venue-specific world: this
// file and `schemas.ts` are the only two modules that may mention `szi`,
// `assetCtxs`, `marginSummary`, `px`, `sz` or any other Hyperliquid field name.
// Every function here is pure and synchronous so it can be tested against
// recorded fixtures with no network.

import { isSymbol, type Millis, type Side, type Symbol, type Timeframe } from '@shared/primitives'
import type {
  Candle,
  FundingData,
  FundingHistoryPoint,
  MarketSnapshot,
  OpenInterestData,
  OrderBook,
  OrderBookLevel,
  Quote,
  Trade,
  TradeSide,
} from '@shared/models/market'
import type { AccountState, AccountSummary, MarginMode, Position } from '@shared/models/account'
import { normalizeAddress } from '@shared/models/account'
import { ProviderError } from '../types'
import type {
  RawAssetCtx,
  RawCandle,
  RawClearinghouseState,
  RawFundingHistoryEntry,
  RawL2Book,
  RawTrade,
} from './schemas'

export const HYPERLIQUID_VENUE = 'hyperliquid' as const

/** Hyperliquid settles funding every hour, not on the 8-hourly CEX convention.
 *  Confirmed from `predictedFundings`, which reports `fundingIntervalHours: 1`
 *  for `HlPerp`. Annualizing against the wrong interval is an 8x error. */
export const FUNDING_INTERVAL_HOURS = 1

const HOURS_PER_YEAR = 24 * 365

/** Our `Timeframe` strings happen to match Hyperliquid's `interval` strings
 *  today. Mapping explicitly anyway makes adding a timeframe to primitives a
 *  compile error here rather than a silent 422 from the exchange. */
const INTERVAL_BY_TIMEFRAME: Record<Timeframe, string> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1h',
  '4h': '4h',
  '1d': '1d',
}

export function toHyperliquidInterval(timeframe: Timeframe): string {
  return INTERVAL_BY_TIMEFRAME[timeframe]
}

/** Hyperliquid names perps by bare ticker ("BTC"), so this is identity — but it
 *  is a function so a venue that says "BTC-PERP" plugs in without a caller
 *  learning about coin naming. */
export function toVenueCoin(symbol: Symbol): string {
  return symbol
}

/**
 * Coin → Symbol, rejecting anything that is not a well-formed ticker.
 *
 * It used to reject anything outside the original three-member set. Now there
 * is no such set to be outside of, and the check is the shape one:
 * `PURR/USDC` and `@107` are spot, out of scope, and unkeyable as feeds.
 *
 * Still returns null rather than throwing, for the original reason: a single
 * socket multiplexes coins we never asked for, and one unusable ticker must not
 * kill the stream.
 */
export function toSymbol(coin: string): Symbol | null {
  return isSymbol(coin) ? coin : null
}

function requireSymbol(coin: string, context: string): Symbol {
  const symbol = toSymbol(coin)
  if (symbol === null) {
    throw new ProviderError('data', context + ': unsupported coin "' + coin + '"')
  }
  return symbol
}

/* ───────────────────────────────────────────────────────── market data ── */

export function normalizeQuote(symbol: Symbol, ctx: RawAssetCtx, ts: Millis): Quote {
  // midPx is absent when one side of the book is empty; mark is the next best
  // "current price", and is what the venue itself settles PnL against.
  const price = ctx.midPx ?? ctx.markPx
  const change24h = price - ctx.prevDayPx
  return {
    symbol,
    venue: HYPERLIQUID_VENUE,
    price,
    markPrice: ctx.markPx,
    oraclePrice: ctx.oraclePx,
    prevDayPrice: ctx.prevDayPx,
    change24h,
    changePct24h: ctx.prevDayPx === 0 ? 0 : change24h / ctx.prevDayPx,
    volume24hUsd: ctx.dayNtlVlm,
    volume24hBase: ctx.dayBaseVlm ?? 0,
    ts,
  }
}

export function normalizeFunding(symbol: Symbol, ctx: RawAssetCtx, ts: Millis): FundingData {
  return {
    symbol,
    venue: HYPERLIQUID_VENUE,
    rate: ctx.funding,
    intervalHours: FUNDING_INTERVAL_HOURS,
    annualizedRate: (ctx.funding * HOURS_PER_YEAR) / FUNDING_INTERVAL_HOURS,
    premium: ctx.premium,
    ts,
  }
}

export function normalizeOpenInterest(
  symbol: Symbol,
  ctx: RawAssetCtx,
  ts: Millis,
): OpenInterestData {
  return {
    symbol,
    venue: HYPERLIQUID_VENUE,
    // Hyperliquid reports OI in base units; the USD figure traders quote is
    // derived here, not published.
    openInterest: ctx.openInterest,
    openInterestUsd: ctx.openInterest * ctx.markPx,
    ts,
  }
}

export function normalizeMarketSnapshot(
  symbol: Symbol,
  ctx: RawAssetCtx,
  ts: Millis,
): MarketSnapshot {
  return {
    symbol,
    venue: HYPERLIQUID_VENUE,
    quote: normalizeQuote(symbol, ctx, ts),
    funding: normalizeFunding(symbol, ctx, ts),
    openInterest: normalizeOpenInterest(symbol, ctx, ts),
  }
}

export function normalizeCandle(raw: RawCandle): Candle {
  return { time: raw.t, open: raw.o, high: raw.h, low: raw.l, close: raw.c, volume: raw.v }
}

export function normalizeCandles(raws: readonly RawCandle[]): Candle[] {
  // Ascending by open time: charting libraries reject an out-of-order series,
  // and a snapshot spliced onto a WS backfill is not guaranteed sorted.
  return raws.map(normalizeCandle).sort((a, b) => a.time - b.time)
}

function normalizeLevel(level: { px: number; sz: number; n?: number }): OrderBookLevel {
  return { price: level.px, size: level.sz, orders: level.n ?? null }
}

export function normalizeOrderBook(raw: RawL2Book, ts: Millis, depth?: number): OrderBook {
  const symbol = requireSymbol(raw.coin, 'order book')
  const [rawBids, rawAsks] = raw.levels
  const limit = depth ?? Number.POSITIVE_INFINITY
  const bids = rawBids.slice(0, limit).map(normalizeLevel)
  const asks = rawAsks.slice(0, limit).map(normalizeLevel)

  // A one-sided book is real (thin market, or a halt). Falling back to the
  // other side's top keeps mid finite, so the window renders a wide spread
  // instead of NaN.
  const bestBid = bids[0]?.price ?? asks[0]?.price ?? 0
  const bestAsk = asks[0]?.price ?? bids[0]?.price ?? 0
  const mid = (bestBid + bestAsk) / 2
  const spread = bestAsk - bestBid

  return {
    symbol,
    venue: HYPERLIQUID_VENUE,
    bids,
    asks,
    mid,
    spread,
    // Rounded to 2dp, which is what `FixtureMarketDataProvider` publishes and
    // what every reader of this field wants. Leaving it raw is not "more
    // precise", it is a second contract: live returned 0.12676600896235685
    // where the fixture venue returned 0.13 for the same book, and the only
    // reason nobody saw it is that `OrderBookBody` happens to call `.toFixed(2)`
    // on the way to the screen. Rounding at the model boundary means the next
    // consumer — an agent tool, a threshold, a log line — cannot see a
    // different number than the chart does.
    spreadBps: mid === 0 ? 0 : Math.round((spread / mid) * 10_000 * 100) / 100,
    // The venue's own clock beats ours for staleness — it says when the book was
    // true, not when we happened to parse it — but it must not be allowed to run
    // ahead of us. Live Hyperliquid came back 0.8s in the FUTURE relative to
    // local time, which turns any `now - book.ts` age into a negative number and
    // any "stale?" comparison into a lie. So: prefer the venue, clamp to now.
    ts: Math.min(raw.time ?? ts, ts),
  }
}

/** "B" is a buy aggressor, "A" a sell — the exchange's shorthand for the side
 *  of the book that got hit, which inverts if you read it as bid/ask. */
function tradeSide(raw: string): TradeSide {
  return raw === 'B' ? 'buy' : 'sell'
}

export function normalizeTrade(raw: RawTrade): Trade | null {
  const symbol = toSymbol(raw.coin)
  if (symbol === null) return null
  return {
    symbol,
    venue: HYPERLIQUID_VENUE,
    price: raw.px,
    size: raw.sz,
    side: tradeSide(raw.side),
    // `tid` is the exchange's own print id. The hash is per-block and shared by
    // every fill in it, so keying on it alone would collapse distinct prints.
    id: raw.tid !== undefined ? String(raw.tid) : raw.time + ':' + raw.px + ':' + raw.sz,
    ts: raw.time,
  }
}

export function normalizeTrades(raws: readonly RawTrade[]): Trade[] {
  return raws.map(normalizeTrade).filter((t): t is Trade => t !== null)
}

export function normalizeFundingHistory(
  raws: readonly RawFundingHistoryEntry[],
): FundingHistoryPoint[] {
  return raws.map((r) => ({ time: r.time, rate: r.fundingRate })).sort((a, b) => a.time - b.time)
}

/** REST `allMids` is a flat record keyed by coin, including spot pairs and
 *  index tickers we do not trade. Narrow it to well-formed perp tickers. */
export function normalizeMids(raw: Record<string, number>): Partial<Record<Symbol, number>> {
  const out: Partial<Record<Symbol, number>> = {}
  for (const [coin, mid] of Object.entries(raw)) {
    const symbol = toSymbol(coin)
    if (symbol !== null) out[symbol] = mid
  }
  return out
}

/* ────────────────────────────────────────────────────────────── account ── */

function marginMode(rawType: string): MarginMode {
  return rawType === 'isolated' ? 'isolated' : 'cross'
}

/** Direction lives in the sign of the size on the wire, and in `side` in our
 *  model. Stripping it here is what stops every consumer re-deriving it. */
function positionSide(signedSize: number): Side {
  return signedSize < 0 ? 'short' : 'long'
}

export function normalizePositions(raw: RawClearinghouseState): Position[] {
  const positions: Position[] = []
  for (const entry of raw.assetPositions) {
    const p = entry.position
    const symbol = toSymbol(p.coin)
    // Not a well-formed perp ticker, or a flat row the venue still lists. Neither is
    // an error, and neither is a position.
    if (symbol === null || p.szi === 0) continue

    const size = Math.abs(p.szi)
    positions.push({
      symbol,
      venue: HYPERLIQUID_VENUE,
      side: positionSide(p.szi),
      size,
      entryPrice: p.entryPx,
      // Hyperliquid sends no mark on the position, but notional is size × mark
      // at the same instant — so dividing recovers exactly the mark that
      // `unrealizedPnl` was computed from. Fetching the mark separately races.
      markPrice: p.positionValue / size,
      notionalUsd: p.positionValue,
      unrealizedPnl: p.unrealizedPnl,
      returnOnEquity: p.returnOnEquity,
      leverage: p.leverage.value,
      marginMode: marginMode(p.leverage.type),
      liquidationPrice: p.liquidationPx,
      marginUsed: p.marginUsed,
      maxLeverage: p.maxLeverage ?? 0,
    })
  }
  return positions
}

export function normalizeAccountSummary(
  address: string,
  raw: RawClearinghouseState,
  ts: Millis,
): AccountSummary {
  return {
    address: normalizeAddress(address),
    venue: HYPERLIQUID_VENUE,
    accountValue: raw.marginSummary.accountValue,
    totalNotionalPosition: raw.marginSummary.totalNtlPos,
    totalMarginUsed: raw.marginSummary.totalMarginUsed,
    // Cross maintenance margin is the only maintenance figure published, and is
    // absent on an account that has never held a cross position.
    maintenanceMarginUsed: raw.crossMaintenanceMarginUsed ?? 0,
    withdrawable: raw.withdrawable ?? 0,
    ts: raw.time ?? ts,
  }
}

export function normalizeAccountState(
  address: string,
  raw: RawClearinghouseState,
  ts: Millis,
): AccountState {
  return {
    summary: normalizeAccountSummary(address, raw, ts),
    positions: normalizePositions(raw),
  }
}
