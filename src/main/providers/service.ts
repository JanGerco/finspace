// Where the venue meets the registry, and the surface the IPC handlers call.
//
// `createProviderTransport` teaches the registry how to open a Hyperliquid feed;
// `createProviderHub` owns one registry for the whole process and hands each
// renderer a per-client handle whose disposal releases every ref that client
// took. That last part is what makes the refcount honest across a window close
// or a renderer crash.

import type { Millis, Symbol, Timeframe } from '@shared/primitives'
import { setSymbolUniverse } from '@shared/symbol-universe'
import { TIMEFRAME_MS, type Candle, type Trade } from '@shared/models/market'
import { feedKeyId, type FeedKey, type FeedKeyId, type FeedPayload, type FeedState } from '@shared/models/feed'
import type { AccountProvider, MarketDataProvider } from './types'
import { ProviderError } from './types'
import { SubscriptionRegistry, type FeedTransport, type RegistryOptions, type Teardown } from './registry'
import { HyperliquidAccountProvider } from './hyperliquid/account'
import { HyperliquidMarketDataProvider } from './hyperliquid/marketData'
import type { MarketFetchRequest } from './requests'

/** Bars kept in a subscribed candles feed. A chart shows a few hundred; more
 *  than this is scrollback the window backfills with MARKET_FETCH instead. */
const CANDLE_WINDOW = 500

/** Account state has no push feed in a read-only app, so it is the one polled
 *  key — 10s is fast enough to watch PnL move without burning the rate limit. */
const ACCOUNT_POLL_MS = 10_000

/** Fallback cadence for a key whose stream failed to open, so it still refreshes
 *  while the socket is down. */
const FALLBACK_POLL_MS = 5_000

/**
 * How long a fetched symbol universe is treated as current.
 *
 * Lazy rather than a timer, deliberately: a timer polling Hyperliquid while
 * nobody is looking at the app is cost with no reader. A market listed five
 * minutes ago becomes reachable the next time anything asks — the renderer at
 * boot, the agent through `list_symbols`, a reload.
 *
 * Ten minutes is well inside the rate limit and well outside the rate at which
 * a venue lists a perp.
 */
const UNIVERSE_TTL_MS = 10 * 60_000

/** Splice a live bar into a cached series: replace the bar with the same open
 *  time, otherwise append. A candle feed re-sends the current bar on every tick,
 *  so appending blindly would produce hundreds of duplicate bars per minute. */
export function mergeCandle(series: readonly Candle[], bar: Candle, limit = CANDLE_WINDOW): Candle[] {
  const index = series.findIndex((c) => c.time === bar.time)
  if (index >= 0) {
    const next = series.slice()
    next[index] = bar
    return next
  }
  const appended = [...series, bar].sort((a, b) => a.time - b.time)
  return appended.length > limit ? appended.slice(-limit) : appended
}

export interface ProviderTransportOptions {
  market: MarketDataProvider
  account: AccountProvider
  /** Bars fetched when a candles feed first opens. */
  candleLimit?: number
  accountPollMs?: Millis
}

export function createProviderTransport(options: ProviderTransportOptions): FeedTransport {
  const { market, account } = options
  const candleLimit = options.candleLimit ?? CANDLE_WINDOW
  const accountPollMs = options.accountPollMs ?? ACCOUNT_POLL_MS

  return {
    stream(key, sink): Teardown | null {
      switch (key.kind) {
        case 'snapshot': {
          const sub = market.subscribeMarketSnapshot(key.symbol, (snapshot) => sink.push(snapshot))
          return () => sub.unsubscribe()
        }
        case 'orderbook': {
          const sub = market.subscribeOrderBook(key.symbol, (book) => sink.push(book))
          return () => sub.unsubscribe()
        }
        case 'candles': {
          const sub = market.subscribeCandles(key.symbol, key.timeframe, (bar) => {
            sink.patch((previous) => mergeCandle(asCandles(previous), bar, candleLimit))
          })
          return () => sub.unsubscribe()
        }
        case 'trades': {
          // Optional on the interface: a venue without a trade feed simply has
          // no tape, and the registry falls back to polling — which returns
          // null for trades, so the window shows "unavailable" rather than lying.
          if (market.subscribeTrades === undefined) return null
          const sub = market.subscribeTrades(key.symbol, (trades) => {
            sink.patch((previous) => [...asTrades(previous), ...trades])
          })
          return () => sub.unsubscribe()
        }
        case 'account':
          return null
      }
    },

    fetch(key): Promise<FeedPayload> | null {
      switch (key.kind) {
        case 'snapshot':
          return market.getMarketSnapshot(key.symbol)
        case 'orderbook':
          return market.getOrderBook(key.symbol)
        case 'candles':
          return market.getCandles(key.symbol, key.timeframe, { limit: candleLimit })
        case 'trades':
          // No REST tape on Hyperliquid. Returning null rather than an empty
          // array keeps "not available" distinct from "no trades yet".
          return null
        case 'account':
          return account.getAccountState(key.address)
      }
    },

    pollIntervalMs(key): Millis {
      return key.kind === 'account' ? accountPollMs : FALLBACK_POLL_MS
    },
  }
}

function asCandles(value: FeedPayload | null): Candle[] {
  return Array.isArray(value) ? (value as Candle[]) : []
}

function asTrades(value: FeedPayload | null): Trade[] {
  return Array.isArray(value) ? (value as Trade[]) : []
}

/* ── the hub the IPC handlers talk to ────────────────────────────────── */

export type MarketFetchResult =
  | { kind: 'candles'; candles: Candle[] }
  | { kind: 'orderbook'; book: Awaited<ReturnType<MarketDataProvider['getOrderBook']>> }
  | { kind: 'snapshot'; snapshot: Awaited<ReturnType<MarketDataProvider['getMarketSnapshot']>> }
  | { kind: 'funding-history'; points: Awaited<ReturnType<MarketDataProvider['getFundingHistory']>> }
  | { kind: 'account'; state: Awaited<ReturnType<AccountProvider['getAccountState']>> }
  | { kind: 'symbols'; symbols: Symbol[] }

/**
 * One renderer's view of the registry.
 *
 * Subscriptions are tracked per client so that closing a window — or losing a
 * renderer entirely — releases exactly the refs that client held, and no others.
 * Subscribing twice to the same key from one client is idempotent: the window
 * already gets every update, and a second ref would never be released.
 */
export interface FeedClient {
  subscribe(key: FeedKey): void
  unsubscribe(key: FeedKey): void
  retry(key: FeedKey): void
  /** Release every subscription this client holds. Call from the webContents
   *  `destroyed` handler; not calling it is a refcount leak. */
  dispose(): void
}

export interface ProviderHub {
  /** Attach a renderer. `send` is called with a full `FeedState` on every
   *  change, including the synchronous replay at subscribe time. */
  connect(send: (state: FeedState) => void): FeedClient
  fetch(request: MarketFetchRequest): Promise<MarketFetchResult>
  /**
   * Fetch the venue's universe and install it as this process's, refreshing it
   * if the cached one has gone stale.
   *
   * Called once at boot so the reducer in main can refuse an unlisted market
   * before the renderer has asked for anything. Same code path as the
   * `symbols` fetch request, so there is one cache and one TTL rather than a
   * boot path and a request path that can disagree.
   */
  loadSymbolUniverse(): Promise<Symbol[]>
  /** For diagnostics and tests: which upstream feeds are open right now. */
  activeKeys(): FeedKeyId[]
  dispose(): void
}

export interface ProviderHubOptions {
  market?: MarketDataProvider
  account?: AccountProvider
  registry?: Partial<Omit<RegistryOptions, 'transport'>>
  transport?: FeedTransport
  /** Injected so a test can watch the universe go stale without waiting ten
   *  minutes. */
  universeTtlMs?: Millis
  now?: () => Millis
}

export function createProviderHub(options: ProviderHubOptions = {}): ProviderHub {
  const market = options.market ?? new HyperliquidMarketDataProvider()
  const account = options.account ?? new HyperliquidAccountProvider()
  const transport = options.transport ?? createProviderTransport({ market, account })
  const registry = new SubscriptionRegistry({ ...options.registry, transport })
  const universeTtlMs = options.universeTtlMs ?? UNIVERSE_TTL_MS
  const now = options.now ?? (() => Date.now())

  /**
   * The venue's universe, cached here and mirrored into `symbol-universe.ts`.
   *
   * Two consumers, one fetch. The renderer asks over MARKET_FETCH and installs
   * the answer in its own process; main installs it here, which is what lets
   * the reducer running in main refuse a market the venue does not list. Every
   * later ask inside the TTL is served from memory, so a renderer reload does
   * not cost an upstream call.
   *
   * A failure is not cached. `setSymbolUniverse` is never called with a partial
   * or empty list on error, so a venue outage leaves the universe as it was —
   * or, on a cold start, `null`, which the gate reads as "cannot refuse".
   */
  let universe: { symbols: Symbol[]; at: Millis } | null = null

  async function listSymbols(): Promise<Symbol[]> {
    if (universe !== null && now() - universe.at < universeTtlMs) return universe.symbols
    const symbols = await market.listSymbols()
    universe = { symbols, at: now() }
    setSymbolUniverse(symbols)
    return symbols
  }

  return {
    connect(send) {
      const held = new Map<FeedKeyId, Teardown>()
      let disposed = false

      return {
        subscribe(key) {
          if (disposed) return
          const id = feedKeyId(key)
          if (held.has(id)) return
          held.set(id, registry.subscribe(key, send))
        },
        unsubscribe(key) {
          const id = feedKeyId(key)
          held.get(id)?.()
          held.delete(id)
        },
        retry(key) {
          if (!disposed) registry.retry(key)
        },
        dispose() {
          disposed = true
          for (const release of held.values()) release()
          held.clear()
        },
      }
    },

    async fetch(request): Promise<MarketFetchResult> {
      switch (request.kind) {
        case 'candles':
          return {
            kind: 'candles',
            candles: await market.getCandles(request.symbol, request.timeframe, {
              limit: request.limit,
              endTime: request.endTime,
            }),
          }
        case 'orderbook':
          return { kind: 'orderbook', book: await market.getOrderBook(request.symbol) }
        case 'snapshot':
          return { kind: 'snapshot', snapshot: await market.getMarketSnapshot(request.symbol) }
        case 'funding-history':
          return {
            kind: 'funding-history',
            points: await market.getFundingHistory(request.symbol, request.lookbackMs),
          }
        case 'account':
          return { kind: 'account', state: await account.getAccountState(request.address) }
        case 'symbols':
          return { kind: 'symbols', symbols: await listSymbols() }
      }
    },

    activeKeys: () => registry.activeKeys(),

    loadSymbolUniverse: () => listSymbols(),

    dispose() {
      registry.dispose()
      // Structural, not `instanceof`: every venue gets to clean up its own
      // sockets and timers, including ones added after this line was written.
      disposeIfPossible(market)
      disposeIfPossible(account)
    },
  }
}

function disposeIfPossible(value: unknown): void {
  const dispose = (value as { dispose?: unknown }).dispose
  if (typeof dispose === 'function') dispose.call(value)
}

/** Re-exported so a caller can size a backfill without importing the models
 *  twice over. */
export function candleRangeMs(timeframe: Timeframe, bars: number): Millis {
  return TIMEFRAME_MS[timeframe] * bars
}

export { ProviderError }
