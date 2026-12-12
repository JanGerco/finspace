// HyperliquidMarketDataProvider — the venue-specific half of `MarketDataProvider`.
//
// Every method here is REST-or-socket plumbing plus one call into
// `normalizers.ts`. If a Hyperliquid field name appears in this file, the
// normalizer is missing a function.

import { isSymbol, type Millis, type Symbol, type Timeframe } from '@shared/primitives'
import {
  TIMEFRAME_MS,
  type Candle,
  type CandleOptions,
  type FundingData,
  type FundingHistoryPoint,
  type MarketSnapshot,
  type OpenInterestData,
  type OrderBook,
  type Quote,
  type Subscription,
  type Trade,
} from '@shared/models/market'
import { ProviderError, type MarketDataProvider } from '../types'
import {
  HyperliquidRestClient,
  HyperliquidSocketClient,
  type RestClientOptions,
  type SocketClientOptions,
} from './client'
import {
  candleSnapshotSchema,
  fundingHistorySchema,
  l2BookSchema,
  metaAndAssetCtxsSchema,
  wsActiveAssetCtxSchema,
  wsCandlePayloadSchema,
  wsTradesSchema,
  type RawAssetCtx,
} from './schemas'
import {
  HYPERLIQUID_VENUE,
  normalizeCandle,
  normalizeCandles,
  normalizeFunding,
  normalizeFundingHistory,
  normalizeMarketSnapshot,
  normalizeOpenInterest,
  normalizeOrderBook,
  normalizeQuote,
  normalizeTrades,
  toHyperliquidInterval,
  toVenueCoin,
} from './normalizers'

/** Default candle backfill. Enough to fill a chart at any timeframe without
 *  approaching the exchange's 5000-bar response cap. */
const DEFAULT_CANDLE_LIMIT = 500

/** Default funding-history window. Hyperliquid caps `fundingHistory` at 500
 *  rows and pays hourly, so ~20 days is the most a single call can return —
 *  asking for more silently truncates rather than erroring. */
const DEFAULT_FUNDING_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000

export interface HyperliquidMarketDataOptions {
  rest?: HyperliquidRestClient | RestClientOptions
  socket?: HyperliquidSocketClient | SocketClientOptions
  now?: () => Millis
}

function asRest(value: HyperliquidMarketDataOptions['rest']): HyperliquidRestClient {
  return value instanceof HyperliquidRestClient ? value : new HyperliquidRestClient(value)
}

function asSocket(value: HyperliquidMarketDataOptions['socket']): HyperliquidSocketClient {
  return value instanceof HyperliquidSocketClient ? value : new HyperliquidSocketClient(value)
}

export class HyperliquidMarketDataProvider implements MarketDataProvider {
  readonly venue = HYPERLIQUID_VENUE

  private readonly rest: HyperliquidRestClient
  private readonly socket: HyperliquidSocketClient
  private readonly now: () => Millis

  constructor(options: HyperliquidMarketDataOptions = {}) {
    this.rest = asRest(options.rest)
    this.socket = asSocket(options.socket)
    this.now = options.now ?? (() => Date.now())
  }

  /* ── one-shot reads ─────────────────────────────────────────────────── */

  /** `metaAndAssetCtxs` returns the whole perp universe — several hundred
   *  assets — for any single symbol. That is the exchange's only shape for this
   *  data; the registry is what stops us paying for it once per window. */
  private async assetContext(symbol: Symbol): Promise<RawAssetCtx> {
    const [meta, contexts] = await this.rest.info(
      { type: 'metaAndAssetCtxs' },
      metaAndAssetCtxsSchema,
      `market context for ${symbol}`,
    )
    const coin = toVenueCoin(symbol)
    const index = meta.universe.findIndex((asset) => asset.name === coin)
    // The two arrays are positionally paired; a mismatch means the venue
    // changed shape, and guessing would attribute one asset's funding to
    // another.
    const context = index >= 0 ? contexts[index] : undefined
    if (context === undefined) {
      throw new ProviderError('not-found', `market context for ${symbol}: not listed on Hyperliquid`)
    }
    return context
  }

  async getMarketSnapshot(symbol: Symbol): Promise<MarketSnapshot> {
    return normalizeMarketSnapshot(symbol, await this.assetContext(symbol), this.now())
  }

  async getQuote(symbol: Symbol): Promise<Quote> {
    return normalizeQuote(symbol, await this.assetContext(symbol), this.now())
  }

  async getFunding(symbol: Symbol): Promise<FundingData> {
    return normalizeFunding(symbol, await this.assetContext(symbol), this.now())
  }

  async getOpenInterest(symbol: Symbol): Promise<OpenInterestData> {
    return normalizeOpenInterest(symbol, await this.assetContext(symbol), this.now())
  }

  async getCandles(
    symbol: Symbol,
    timeframe: Timeframe,
    options: CandleOptions = {},
  ): Promise<Candle[]> {
    const endTime = options.endTime ?? this.now()
    // `limit` is a bar COUNT, but `candleSnapshot` only speaks in time windows —
    // so the count has to be spent twice: once to size the request, and again to
    // trim the response. Sizing alone was the bug. Hyperliquid includes the bar
    // that *contains* `startTime`, so a window exactly `limit` bar-widths long
    // comes back holding `limit + 1` bars: asking live for 200 bars of BTC 15m
    // returned 201, while `FixtureMarketDataProvider` honoured 200 exactly. Two
    // implementations of one `MarketDataProvider` disagreeing about the contract
    // is the actual defect here; the off-by-one is only how it surfaced.
    //
    // The window is deliberately left generous rather than shrunk by one bar.
    // Over-asking costs nothing and survives a venue-side gap or a partial
    // current bar; under-asking silently returns 199.
    const limit = options.limit ?? DEFAULT_CANDLE_LIMIT
    const startTime = options.startTime ?? endTime - limit * TIMEFRAME_MS[timeframe]

    const raw = await this.rest.info(
      {
        type: 'candleSnapshot',
        req: {
          coin: toVenueCoin(symbol),
          interval: toHyperliquidInterval(timeframe),
          startTime,
          endTime,
        },
      },
      candleSnapshotSchema,
      `candles for ${symbol} ${timeframe}`,
    )
    const candles = normalizeCandles(raw)

    // An explicit `startTime` means the caller asked for a RANGE, and
    // `CandleOptions` says `limit` is ignored then — trimming would throw away
    // the old end of a window the caller named on purpose. `endTime` alone does
    // not suppress the trim: that is still "the last N bars", just ending
    // somewhere other than now, which is how the fixture venue reads it too.
    if (options.startTime !== undefined) return candles
    // Keep the NEWEST `limit`: the surplus bar is always at the old end, and the
    // newest bar (possibly still open) is the one a chart cannot afford to lose.
    // `slice(-0)` is `slice(0)` — the whole array — so a zero limit has to be
    // said out loud rather than trusted to the negative index.
    return limit > 0 ? candles.slice(-limit) : []
  }

  async getOrderBook(symbol: Symbol): Promise<OrderBook> {
    const raw = await this.rest.info(
      { type: 'l2Book', coin: toVenueCoin(symbol) },
      l2BookSchema,
      `order book for ${symbol}`,
    )
    return normalizeOrderBook(raw, this.now())
  }

  /** Realized funding, oldest first. Hyperliquid genuinely serves this, unlike
   *  open-interest history — see the note in `registry.ts`. */
  async getFundingHistory(
    symbol: Symbol,
    lookbackMs: Millis = DEFAULT_FUNDING_LOOKBACK_MS,
  ): Promise<FundingHistoryPoint[]> {
    const endTime = this.now()
    const raw = await this.rest.info(
      { type: 'fundingHistory', coin: toVenueCoin(symbol), startTime: endTime - lookbackMs, endTime },
      fundingHistorySchema,
      `funding history for ${symbol}`,
    )
    return normalizeFundingHistory(raw)
  }

  /**
   * The whole perp universe, busiest first.
   *
   * This was `SYMBOLS.filter(listed)` — a validation helper that could only ever
   * return a subset of three. It is now the source of truth,
   * and the change is one line of filtering removed plus a sort.
   *
   * The sort is free. `metaAndAssetCtxs` returns two positionally paired arrays
   * and the context half already carries `dayNtlVlm`, which is the request this
   * method was already making — so ordering by 24h notional volume costs one
   * zip and no extra traffic. That ordering is what `listSymbols` promises its
   * callers, and it is why the palette's default rows are the markets anyone is
   * actually trading rather than the alphabet.
   *
   * Delisted assets are dropped, and so is anything whose name is not a
   * well-formed ticker: `isSymbol` is the same shape check every other entry
   * point uses, and a name that fails it could not be keyed as a feed anyway.
   */
  async listSymbols(): Promise<Symbol[]> {
    const [meta, contexts] = await this.rest.info(
      { type: 'metaAndAssetCtxs' },
      metaAndAssetCtxsSchema,
      'perp universe',
    )
    const listed: { symbol: Symbol; volume: number }[] = []
    meta.universe.forEach((asset, index) => {
      if (asset.isDelisted === true) return
      if (!isSymbol(asset.name)) return
      listed.push({ symbol: asset.name, volume: contexts[index]?.dayNtlVlm ?? 0 })
    })
    // Ties broken by name so the order is stable across calls: the digit
    // hotkeys read off this, and a set of bindings that reshuffles between two
    // fetches is a set nobody can learn.
    listed.sort((a, b) => (b.volume === a.volume ? a.symbol.localeCompare(b.symbol) : b.volume - a.volume))
    return listed.map((entry) => entry.symbol)
  }

  /* ── live feeds ─────────────────────────────────────────────────────── */

  subscribeMarketSnapshot(symbol: Symbol, cb: (snapshot: MarketSnapshot) => void): Subscription {
    return this.feed({ channel: 'activeAssetCtx', coin: toVenueCoin(symbol) }, (data) => {
      const parsed = wsActiveAssetCtxSchema.safeParse(data)
      if (!parsed.success) return
      cb(normalizeMarketSnapshot(symbol, parsed.data.ctx, this.now()))
    })
  }

  subscribeOrderBook(symbol: Symbol, cb: (book: OrderBook) => void): Subscription {
    return this.feed({ channel: 'l2Book', coin: toVenueCoin(symbol) }, (data) => {
      const parsed = l2BookSchema.safeParse(data)
      if (!parsed.success) return
      cb(normalizeOrderBook(parsed.data, this.now()))
    })
  }

  subscribeCandles(
    symbol: Symbol,
    timeframe: Timeframe,
    cb: (candle: Candle) => void,
  ): Subscription {
    const feed = {
      channel: 'candle' as const,
      coin: toVenueCoin(symbol),
      interval: toHyperliquidInterval(timeframe),
    }
    return this.feed(feed, (data) => {
      const parsed = wsCandlePayloadSchema.safeParse(data)
      if (!parsed.success) return
      // The channel documents `Candle[]` but sends a bare object; accept both
      // so a future change on their side is not an outage on ours.
      const bars = Array.isArray(parsed.data) ? parsed.data : [parsed.data]
      for (const bar of bars) cb(normalizeCandle(bar))
    })
  }

  subscribeTrades(symbol: Symbol, cb: (trades: Trade[]) => void): Subscription {
    return this.feed({ channel: 'trades', coin: toVenueCoin(symbol) }, (data) => {
      const parsed = wsTradesSchema.safeParse(data)
      if (!parsed.success) return
      const trades = normalizeTrades(parsed.data)
      // Batched pushes stay batched: a tape window appending 40 prints in one
      // render beats 40 renders.
      if (trades.length > 0) cb(trades)
    })
  }

  private feed(
    feed: Parameters<HyperliquidSocketClient['subscribe']>[0],
    listener: (data: unknown) => void,
  ): Subscription {
    const off = this.socket.subscribe(feed, listener)
    return { unsubscribe: off }
  }

  dispose(): void {
    this.socket.dispose()
  }
}
