// A venue that isn't one.
//
// `FixtureMarketDataProvider` and `FixtureAccountProvider` implement the SAME
// interfaces as Hyperliquid, so they slot into `createProviderHub` in the
// place a real venue would and every layer above — registry, IPC, windows —
// runs its normal code path. That is the point: this is not a mock the UI knows
// about, it is a second venue that happens to be synthetic, and the only
// component in the app aware of the difference is the one that picks it.
//
// Data comes from `series.ts`, which is a pure function of (symbol, time), so
// the desk animates without this file holding a single piece of market state.

import { asSymbol, type Millis, type Symbol, type Timeframe, type Venue } from '@shared/primitives'
import { TIMEFRAME_MS } from '@shared/models/market'
import type {
  Candle,
  CandleOptions,
  FundingData,
  FundingHistoryPoint,
  MarketSnapshot,
  OpenInterestData,
  OrderBook,
  Quote,
  Subscription,
  Trade,
  TradeSide,
} from '@shared/models/market'
import type { AccountState, AccountSummary, Position } from '@shared/models/account'
import { normalizeAddress } from '@shared/models/account'
import type { AccountProvider, MarketDataProvider } from '../types'
import {
  barOpenTime,
  candleAt,
  candleSeries,
  FIXTURE_SYMBOLS,
  fundingRateAt,
  levelOrders,
  levelSize,
  openInterestAt,
  premiumAt,
  priceAt,
  roundPrice,
  tickSize,
  volume24hUsdAt,
  FIXTURE_HOUR_MS as HOUR,
} from './series'

/** The venue this pretends to be. It reports `hyperliquid` rather than a
 *  `fixture` venue of its own because `Venue` is a closed union the whole app
 *  narrows on — widening it to carry a test double would leak
 *  the fixture into the agent's action space and into saved workspaces. What
 *  source is in use is reported once, by the app, not smuggled through the
 *  data. */
const VENUE: Venue = 'hyperliquid'

/** Cadences. Fast enough that the desk is visibly live, slow enough that a
 *  screenshot is legible and the renderer is not re-laying out every frame. */
const SNAPSHOT_MS = 1_000
const CANDLE_MS = 1_000
const BOOK_MS = 700
const TAPE_MS = 1_200

/** Levels each side of the book. The window renders as many as it has room for. */
const BOOK_DEPTH = 25

export interface FixtureOptions {
  /** Clock, injectable so tests can drive the series without waiting. */
  now?: () => Millis
}

/* ------------------------------------------------------------ market data */

export class FixtureMarketDataProvider implements MarketDataProvider {
  readonly venue = VENUE
  private readonly now: () => Millis
  private readonly timers = new Set<ReturnType<typeof setInterval>>()

  constructor(options: FixtureOptions = {}) {
    this.now = options.now ?? (() => Date.now())
  }

  /** Every subscription is one interval, registered so `dispose` can stop the
   *  lot — an orphaned interval in main outlives the window that wanted it. */
  private every(ms: Millis, tick: () => void): Subscription {
    tick()
    const timer = setInterval(tick, ms)
    // A poll for market data must never hold the process open at quit.
    timer.unref?.()
    this.timers.add(timer)
    let live = true
    return {
      unsubscribe: () => {
        if (!live) return // idempotent, per the Subscription contract
        live = false
        clearInterval(timer)
        this.timers.delete(timer)
      },
    }
  }

  quoteAt(symbol: Symbol, ts: Millis): Quote {
    const price = roundPrice(symbol, priceAt(symbol, ts))
    const prevDayPrice = roundPrice(symbol, priceAt(symbol, ts - 24 * HOUR))
    const oraclePrice = roundPrice(symbol, price / (1 + premiumAt(symbol, ts)))
    const volumeUsd = volume24hUsdAt(symbol, ts)

    return {
      symbol,
      venue: VENUE,
      price,
      // Mark and mid differ by a hair on a real venue; equal values would hide
      // a bug in any window that assumes they can diverge.
      markPrice: roundPrice(symbol, price * 1.00002),
      oraclePrice,
      prevDayPrice,
      change24h: roundPrice(symbol, price - prevDayPrice),
      changePct24h: price / prevDayPrice - 1,
      volume24hUsd: Math.round(volumeUsd),
      volume24hBase: Math.round((volumeUsd / price) * 100) / 100,
      ts,
    }
  }

  fundingAt(symbol: Symbol, ts: Millis): FundingData {
    const rate = fundingRateAt(symbol, ts)
    return {
      symbol,
      venue: VENUE,
      rate,
      // Hourly, like Hyperliquid — the interval is what makes the rate mean
      // anything, so the fixture commits to one rather than leaving it implied.
      intervalHours: 1,
      annualizedRate: rate * 24 * 365,
      premium: premiumAt(symbol, ts),
      ts,
    }
  }

  openInterestFor(symbol: Symbol, ts: Millis): OpenInterestData {
    const openInterest = Math.round(openInterestAt(symbol, ts) * 100) / 100
    return {
      symbol,
      venue: VENUE,
      openInterest,
      openInterestUsd: Math.round(openInterest * priceAt(symbol, ts)),
      ts,
    }
  }

  snapshotAt(symbol: Symbol, ts: Millis): MarketSnapshot {
    return {
      symbol,
      venue: VENUE,
      quote: this.quoteAt(symbol, ts),
      funding: this.fundingAt(symbol, ts),
      openInterest: this.openInterestFor(symbol, ts),
    }
  }

  bookAt(symbol: Symbol, ts: Millis): OrderBook {
    const tick = tickSize(symbol)
    const mid = priceAt(symbol, ts)
    // Half-spread of one tick, so mid sits exactly between the touch prices and
    // `spread` is a real number rather than zero.
    const bestBid = roundPrice(symbol, Math.floor(mid / tick) * tick)
    const bestAsk = roundPrice(symbol, bestBid + tick)

    const bids = Array.from({ length: BOOK_DEPTH }, (_, i) => ({
      price: roundPrice(symbol, bestBid - i * tick),
      size: levelSize(symbol, 'bid', i, ts),
      orders: levelOrders(symbol, 'bid', i, ts),
    }))
    const asks = Array.from({ length: BOOK_DEPTH }, (_, i) => ({
      price: roundPrice(symbol, bestAsk + i * tick),
      size: levelSize(symbol, 'ask', i, ts),
      orders: levelOrders(symbol, 'ask', i, ts),
    }))

    const bookMid = (bestBid + bestAsk) / 2
    const spread = bestAsk - bestBid
    return {
      symbol,
      venue: VENUE,
      bids,
      asks,
      mid: roundPrice(symbol, bookMid),
      spread: roundPrice(symbol, spread),
      spreadBps: Math.round((spread / bookMid) * 10_000 * 100) / 100,
      ts,
    }
  }

  /** A short burst of prints around the mid. Side follows the direction the
   *  path has moved since the last burst, so the tape agrees with the chart. */
  tradesAt(symbol: Symbol, ts: Millis, sinceMs: Millis): Trade[] {
    const drift = priceAt(symbol, ts) - priceAt(symbol, ts - sinceMs)
    const count = 1 + (Math.floor(ts / 137) % 3)
    const unitSize = symbol === 'BTC' ? 0.14 : symbol === 'ETH' ? 2.4 : 62
    return Array.from({ length: count }, (_, i) => {
      const at = ts - Math.floor((sinceMs * i) / count)
      const side: TradeSide = drift === 0 ? (i % 2 === 0 ? 'buy' : 'sell') : drift > 0 ? 'buy' : 'sell'
      const wobble = ((Math.floor(at / 7) % 100) / 100) * 1.8 + 0.15
      return {
        symbol,
        venue: VENUE,
        price: roundPrice(symbol, priceAt(symbol, at)),
        size: Math.round(unitSize * wobble * 1000) / 1000,
        side,
        id: `fx-${symbol}-${at}-${i}`,
        ts: at,
      }
    })
  }

  /* ---- MarketDataProvider: one-shot reads ------------------------------ */

  async getQuote(symbol: Symbol): Promise<Quote> {
    return this.quoteAt(symbol, this.now())
  }

  async getCandles(
    symbol: Symbol,
    timeframe: Timeframe,
    options: CandleOptions = {},
  ): Promise<Candle[]> {
    const now = this.now()
    const limit = options.limit ?? 200
    if (options.startTime !== undefined) {
      const span = TIMEFRAME_MS[timeframe]
      const from = barOpenTime(timeframe, options.startTime)
      const to = barOpenTime(timeframe, options.endTime ?? now)
      const bars = Math.min(2000, Math.max(1, Math.floor((to - from) / span) + 1))
      return candleSeries(symbol, timeframe, bars, now, to)
    }
    return candleSeries(symbol, timeframe, limit, now, options.endTime)
  }

  async getFunding(symbol: Symbol): Promise<FundingData> {
    return this.fundingAt(symbol, this.now())
  }

  async getOpenInterest(symbol: Symbol): Promise<OpenInterestData> {
    return this.openInterestFor(symbol, this.now())
  }

  async getOrderBook(symbol: Symbol): Promise<OrderBook> {
    return this.bookAt(symbol, this.now())
  }

  async getMarketSnapshot(symbol: Symbol): Promise<MarketSnapshot> {
    return this.snapshotAt(symbol, this.now())
  }

  /** Hourly points, oldest first — the shape Hyperliquid publishes, so the
   *  derivatives window's funding chart has something real to draw. */
  async getFundingHistory(symbol: Symbol, lookbackMs = 7 * 24 * HOUR): Promise<FundingHistoryPoint[]> {
    const now = this.now()
    const start = Math.floor((now - lookbackMs) / HOUR) * HOUR
    const points: FundingHistoryPoint[] = []
    for (let time = start; time <= now; time += HOUR) {
      points.push({ time, rate: fundingRateAt(symbol, time) })
    }
    return points
  }

  /** The venue's whole universe, which for this one is three markets and an
   *  honest answer — see FIXTURE_SYMBOLS. Ordered busiest first, as the
   *  interface now asks. */
  async listSymbols(): Promise<Symbol[]> {
    return [...FIXTURE_SYMBOLS]
  }

  /* ---- MarketDataProvider: live feeds ---------------------------------- */

  subscribeMarketSnapshot(symbol: Symbol, cb: (snapshot: MarketSnapshot) => void): Subscription {
    return this.every(SNAPSHOT_MS, () => cb(this.snapshotAt(symbol, this.now())))
  }

  subscribeOrderBook(symbol: Symbol, cb: (book: OrderBook) => void): Subscription {
    return this.every(BOOK_MS, () => cb(this.bookAt(symbol, this.now())))
  }

  subscribeCandles(symbol: Symbol, timeframe: Timeframe, cb: (candle: Candle) => void): Subscription {
    // The current bar only. The registry splices it into the cached series by
    // open time, which is exactly how a venue's candle stream behaves.
    return this.every(CANDLE_MS, () => {
      const now = this.now()
      cb(candleAt(symbol, timeframe, barOpenTime(timeframe, now), now))
    })
  }

  subscribeTrades(symbol: Symbol, cb: (trades: Trade[]) => void): Subscription {
    return this.every(TAPE_MS, () => cb(this.tradesAt(symbol, this.now(), TAPE_MS)))
  }

  /** Stops every interval this provider started. Called from the hub's own
   *  dispose, so quitting the app leaves nothing running. */
  dispose(): void {
    for (const timer of this.timers) clearInterval(timer)
    this.timers.clear()
  }
}

/* ---------------------------------------------------------------- account */

/**
 * The demo book.
 *
 * Fixed sizes and entries, chosen to exercise every branch a positions window
 * has: a long and a short, cross and isolated margin, a liquidation price and
 * the absence of one, and a mix of winning and losing PnL at the anchor prices.
 * Marks and PnL are recomputed from `priceAt` on every read, so the numbers
 * move with the same path the chart is drawing.
 */
interface FixtureLot {
  symbol: Symbol
  side: 'long' | 'short'
  size: number
  entryPrice: number
  leverage: number
  marginMode: 'cross' | 'isolated'
  maxLeverage: number
}

/*
 * The entries are anchored to the price level in `series.ts`, so they move when
 * it does. They were 108_420 / 4_355.6 / 212.84 against a 112k BTC; leaving
 * them there when the anchor dropped to 80k would have opened the desk on a
 * long 26% underwater and a short 100% in profit, which is not a demo book, it
 * is a margin call. Each one is the old entry scaled by the anchor's own ratio,
 * which preserves the thing that was chosen — a clear winner, a clear loser,
 * and PnL big enough to read at a glance rather than technically non-zero.
 *
 * Unlike the anchors, these are deliberately NOT round: an entry price is a
 * fill, and fills land wherever the book was.
 */
const DEMO_BOOK: readonly FixtureLot[] = [
  { symbol: asSymbol('BTC'), side: 'long', size: 1.85, entryPrice: 77_442.9, leverage: 5, marginMode: 'cross', maxLeverage: 40 },
  { symbol: asSymbol('ETH'), side: 'long', size: 42, entryPrice: 2_592.6, leverage: 8, marginMode: 'isolated', maxLeverage: 25 },
  { symbol: asSymbol('SOL'), side: 'short', size: 1_250, entryPrice: 103.82, leverage: 3, marginMode: 'isolated', maxLeverage: 20 },
]

/** Free collateral beyond what the book above uses. Scaled with the entries
 *  above for the same reason: the book's margin fell with the price level, and
 *  an unchanged pile of cash beside it would turn the demo account from a
 *  trader running about 1.9x into one sitting mostly idle. */
const FIXTURE_FREE_COLLATERAL = 105_000

export class FixtureAccountProvider implements AccountProvider {
  readonly venue = VENUE
  private readonly now: () => Millis

  constructor(options: FixtureOptions = {}) {
    this.now = options.now ?? (() => Date.now())
  }

  positionsAt(ts: Millis): Position[] {
    return DEMO_BOOK.map((lot) => {
      const markPrice = roundPrice(lot.symbol, priceAt(lot.symbol, ts) * 1.00002)
      const direction = lot.side === 'long' ? 1 : -1
      const unrealizedPnl = (markPrice - lot.entryPrice) * lot.size * direction
      const notionalUsd = markPrice * lot.size
      const marginUsed = notionalUsd / lot.leverage

      return {
        symbol: lot.symbol,
        venue: VENUE,
        side: lot.side,
        size: lot.size,
        entryPrice: lot.entryPrice,
        markPrice,
        notionalUsd: Math.round(notionalUsd * 100) / 100,
        unrealizedPnl: Math.round(unrealizedPnl * 100) / 100,
        returnOnEquity: unrealizedPnl / marginUsed,
        leverage: lot.leverage,
        marginMode: lot.marginMode,
        // Cross draws on the whole account, so the cross lot genuinely has no
        // liquidation price of its own — the case `liquidationPrice: null` exists for, and the
        // one a window is most likely to render as a bogus 0.
        liquidationPrice:
          lot.marginMode === 'cross'
            ? null
            : roundPrice(lot.symbol, lot.entryPrice * (1 - (direction * 0.92) / lot.leverage)),
        marginUsed: Math.round(marginUsed * 100) / 100,
        maxLeverage: lot.maxLeverage,
      }
    })
  }

  async getPositions(_address: string): Promise<Position[]> {
    return this.positionsAt(this.now())
  }

  async getAccountSummary(address: string): Promise<AccountSummary> {
    return (await this.getAccountState(address)).summary
  }

  /** Summary and positions from one pass, so they always describe the same
   *  instant — the reason `AccountState` exists as a pair at all. */
  async getAccountState(address: string): Promise<AccountState> {
    const ts = this.now()
    const positions = this.positionsAt(ts)

    const totalNotional = positions.reduce((sum, p) => sum + p.notionalUsd, 0)
    const totalMargin = positions.reduce((sum, p) => sum + p.marginUsed, 0)
    const unrealized = positions.reduce((sum, p) => sum + p.unrealizedPnl, 0)
    const accountValue = FIXTURE_FREE_COLLATERAL + totalMargin + unrealized

    return {
      summary: {
        // Echoed back rather than replaced: whatever address was entered is the
        // one the window should show, even though the book behind it is fixed.
        address: normalizeAddress(address),
        venue: VENUE,
        accountValue: Math.round(accountValue * 100) / 100,
        totalNotionalPosition: Math.round(totalNotional * 100) / 100,
        totalMarginUsed: Math.round(totalMargin * 100) / 100,
        maintenanceMarginUsed: Math.round(totalMargin * 0.3 * 100) / 100,
        withdrawable: Math.round((accountValue - totalMargin) * 100) / 100,
        ts,
      },
      positions,
    }
  }
}

export function createFixtureProviders(options: FixtureOptions = {}): {
  market: FixtureMarketDataProvider
  account: FixtureAccountProvider
} {
  return {
    market: new FixtureMarketDataProvider(options),
    account: new FixtureAccountProvider(options),
  }
}
