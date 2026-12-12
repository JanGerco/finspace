// The wiring between provider and registry, and the per-renderer handle the IPC
// layer holds. The bug this file exists to catch is a refcount leak: a window
// closes, its handle is disposed, and the upstream feed stays open forever.

import { describe, expect, it, vi } from 'vitest'
import { asSymbol, type Symbol, type Timeframe } from '@shared/primitives'
import type { Candle, MarketSnapshot, OrderBook, Trade } from '@shared/models/market'
import type { AccountState } from '@shared/models/account'
import type { FeedKey, FeedState } from '@shared/models/feed'
import { feedKeyId } from '@shared/models/feed'
import type { AccountProvider, MarketDataProvider } from './types'
import { createProviderHub, createProviderTransport, mergeCandle } from './service'
import { SubscriptionRegistry } from './registry'

const BTC_SNAPSHOT: FeedKey = { kind: 'snapshot', symbol: asSymbol('BTC') }
const BTC_15M: FeedKey = { kind: 'candles', symbol: asSymbol('BTC'), timeframe: '15m' }
const BTC_TRADES: FeedKey = { kind: 'trades', symbol: asSymbol('BTC') }
const ACCOUNT: FeedKey = { kind: 'account', address: '0x' + 'b'.repeat(40) }

function candle(time: number, close: number): Candle {
  return { time, open: close, high: close, low: close, close, volume: 1 }
}

/** A provider whose subscriptions are all observable, so the test can assert
 *  what the transport actually opened and closed. */
function stubProviders() {
  const opened: string[] = []
  const closed: string[] = []
  const snapshotCbs: ((s: MarketSnapshot) => void)[] = []
  const candleCbs: ((c: Candle) => void)[] = []
  const tradeCbs: ((t: Trade[]) => void)[] = []

  const subscription = (label: string) => ({
    unsubscribe: () => {
      closed.push(label)
    },
  })

  const market: MarketDataProvider = {
    venue: 'hyperliquid',
    getQuote: vi.fn(),
    getCandles: vi.fn(async (_s: Symbol, _t: Timeframe) => [candle(1, 10)]),
    getFunding: vi.fn(),
    getOpenInterest: vi.fn(),
    getOrderBook: vi.fn(async () => ({ symbol: 'BTC' }) as unknown as OrderBook),
    getMarketSnapshot: vi.fn(async () => ({ symbol: 'BTC' }) as unknown as MarketSnapshot),
    getFundingHistory: vi.fn(async () => [{ time: 1, rate: 0.1 }]),
    listSymbols: vi.fn(async () => ['BTC'] as Symbol[]),
    subscribeMarketSnapshot: (_s, cb) => {
      opened.push('snapshot')
      snapshotCbs.push(cb)
      return subscription('snapshot')
    },
    subscribeOrderBook: () => {
      opened.push('orderbook')
      return subscription('orderbook')
    },
    subscribeCandles: (_s, _t, cb) => {
      opened.push('candles')
      candleCbs.push(cb)
      return subscription('candles')
    },
    subscribeTrades: (_s, cb) => {
      opened.push('trades')
      tradeCbs.push(cb)
      return subscription('trades')
    },
  }

  const account: AccountProvider = {
    venue: 'hyperliquid',
    getAccountSummary: vi.fn(),
    getPositions: vi.fn(),
    getAccountState: vi.fn(async () => ({ summary: { accountValue: 1 }, positions: [] }) as unknown as AccountState),
  }

  return { market, account, opened, closed, snapshotCbs, candleCbs, tradeCbs }
}

describe('mergeCandle', () => {
  it('replaces the open bar instead of appending a duplicate', () => {
    // The candle channel re-sends the current bar on every tick; appending
    // blindly produces hundreds of bars a minute at the same timestamp.
    const series = [candle(1, 10), candle(2, 11)]
    const merged = mergeCandle(series, candle(2, 12))

    expect(merged).toHaveLength(2)
    expect(merged[1]!.close).toBe(12)
  })

  it('appends a genuinely new bar and keeps the series sorted', () => {
    const merged = mergeCandle([candle(2, 11)], candle(1, 10))
    expect(merged.map((c) => c.time)).toEqual([1, 2])
  })

  it('caps the series so an all-day chart cannot grow without bound', () => {
    const series = Array.from({ length: 5 }, (_, i) => candle(i, i))
    const merged = mergeCandle(series, candle(99, 99), 3)

    expect(merged).toHaveLength(3)
    expect(merged[merged.length - 1]!.time).toBe(99)
  })
})

describe('createProviderTransport', () => {
  it('streams the kinds the venue pushes and polls the ones it does not', () => {
    const { market, account, opened } = stubProviders()
    const transport = createProviderTransport({ market, account })
    const sink = { push: vi.fn(), patch: vi.fn(), fail: vi.fn() }

    expect(transport.stream(BTC_SNAPSHOT, sink)).not.toBeNull()
    expect(transport.stream(BTC_15M, sink)).not.toBeNull()
    // Account has no push feed in a read-only app: it is the polled key.
    expect(transport.stream(ACCOUNT, sink)).toBeNull()
    expect(opened).toEqual(['snapshot', 'candles'])
  })

  it('merges a pushed bar into the cached series rather than replacing it', () => {
    const { market, account, candleCbs } = stubProviders()
    const transport = createProviderTransport({ market, account })
    let series: Candle[] = [candle(1, 10)]
    const sink = {
      push: vi.fn(),
      patch: (next: (previous: unknown) => unknown) => {
        series = next(series) as Candle[]
      },
      fail: vi.fn(),
    }

    transport.stream(BTC_15M, sink as never)
    candleCbs[0]!(candle(2, 11))

    expect(series.map((c) => c.time)).toEqual([1, 2])
  })

  it('appends a pushed trade batch to the tape', () => {
    const { market, account, tradeCbs } = stubProviders()
    const transport = createProviderTransport({ market, account })
    let tape: Trade[] = []
    const sink = {
      push: vi.fn(),
      patch: (next: (previous: unknown) => unknown) => {
        tape = next(tape) as Trade[]
      },
      fail: vi.fn(),
    }

    transport.stream(BTC_TRADES, sink as never)
    tradeCbs[0]!([{ id: 'a' } as Trade, { id: 'b' } as Trade])

    expect(tape.map((t) => t.id)).toEqual(['a', 'b'])
  })

  it('offers no one-shot read for a trade tape', () => {
    const { market, account } = stubProviders()
    const transport = createProviderTransport({ market, account })

    // Null, not an empty array: "no tape available" and "no trades yet" are
    // different things for the window to render.
    expect(transport.fetch(BTC_TRADES)).toBeNull()
    expect(transport.fetch(BTC_SNAPSHOT)).not.toBeNull()
  })

  it('polls account state more slowly than a failed market feed retries', () => {
    const { market, account } = stubProviders()
    const transport = createProviderTransport({ market, account })

    expect(transport.pollIntervalMs(ACCOUNT)).toBeGreaterThan(
      transport.pollIntervalMs(BTC_SNAPSHOT),
    )
  })

  it('falls back to polling a venue with no trade feed at all', () => {
    const { market, account } = stubProviders()
    const noTape: MarketDataProvider = { ...market, subscribeTrades: undefined }
    const transport = createProviderTransport({ market: noTape, account })

    expect(transport.stream(BTC_TRADES, { push: vi.fn(), patch: vi.fn(), fail: vi.fn() })).toBeNull()
  })
})

describe('provider hub', () => {
  it('shares one upstream feed across two renderers', async () => {
    const { market, account, opened } = stubProviders()
    const hub = createProviderHub({ market, account })
    const a: FeedState[] = []
    const b: FeedState[] = []

    const clientA = hub.connect((s) => a.push(s))
    const clientB = hub.connect((s) => b.push(s))
    clientA.subscribe(BTC_SNAPSHOT)
    clientB.subscribe(BTC_SNAPSHOT)
    await vi.waitFor(() => expect(a[a.length - 1]!.status).toBe('live'))

    expect(opened.filter((o) => o === 'snapshot')).toHaveLength(1)
    expect(hub.activeKeys()).toEqual([feedKeyId(BTC_SNAPSHOT)])
    expect(b[0]!.id).toBe(feedKeyId(BTC_SNAPSHOT))
    hub.dispose()
  })

  it('ignores a repeat subscribe from the same renderer', () => {
    const { market, account } = stubProviders()
    const registry = new SubscriptionRegistry({
      transport: createProviderTransport({ market, account }),
    })
    const hub = createProviderHub({ market, account, transport: createProviderTransport({ market, account }) })
    const client = hub.connect(() => {})

    client.subscribe(BTC_SNAPSHOT)
    client.subscribe(BTC_SNAPSHOT)

    // A window already gets every update; a second ref would never be released.
    expect(hub.activeKeys()).toEqual([feedKeyId(BTC_SNAPSHOT)])
    client.dispose()
    expect(hub.activeKeys()).toEqual([])
    registry.dispose()
    hub.dispose()
  })

  it('releases exactly the refs one renderer held when it goes away', async () => {
    const { market, account, closed } = stubProviders()
    const hub = createProviderHub({ market, account })
    const clientA = hub.connect(() => {})
    const clientB = hub.connect(() => {})
    clientA.subscribe(BTC_SNAPSHOT)
    clientB.subscribe(BTC_SNAPSHOT)

    clientA.dispose()

    // The other renderer still wants it, so nothing upstream closed.
    expect(closed).toHaveLength(0)
    expect(hub.activeKeys()).toEqual([feedKeyId(BTC_SNAPSHOT)])

    clientB.dispose()
    expect(closed).toContain('snapshot')
    expect(hub.activeKeys()).toEqual([])
    hub.dispose()
  })

  it('drops the feed when its only window unsubscribes', () => {
    const { market, account, closed } = stubProviders()
    const hub = createProviderHub({ market, account })
    const client = hub.connect(() => {})

    client.subscribe(BTC_15M)
    client.unsubscribe(BTC_15M)

    expect(closed).toContain('candles')
    expect(hub.activeKeys()).toEqual([])
    hub.dispose()
  })

  it('serves one-shot fetches without opening a feed', async () => {
    const { market, account, opened } = stubProviders()
    const hub = createProviderHub({ market, account })

    const candles = await hub.fetch({ kind: 'candles', symbol: asSymbol('BTC'), timeframe: '15m', limit: 10 })
    const funding = await hub.fetch({ kind: 'funding-history', symbol: asSymbol('BTC') })
    const symbols = await hub.fetch({ kind: 'symbols' })

    expect(candles).toEqual({ kind: 'candles', candles: [candle(1, 10)] })
    expect(funding).toEqual({ kind: 'funding-history', points: [{ time: 1, rate: 0.1 }] })
    expect(symbols).toEqual({ kind: 'symbols', symbols: ['BTC'] })
    expect(opened).toHaveLength(0)
    expect(hub.activeKeys()).toEqual([])
    hub.dispose()
  })

  it('ignores subscribes from a renderer that has already gone', () => {
    const { market, account } = stubProviders()
    const hub = createProviderHub({ market, account })
    const client = hub.connect(() => {})

    client.dispose()
    client.subscribe(BTC_SNAPSHOT)

    expect(hub.activeKeys()).toEqual([])
    hub.dispose()
  })
})
