// The fixture venue against the provider contract.
//
// The value of these tests is not that the numbers are right — they are
// invented. It is that the fixture obeys the same contract Hyperliquid does, so
// "it worked on fixtures" means the registry, the IPC layer and the windows
// were exercised for real.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProviderHub } from '../service'
import { FixtureAccountProvider, FixtureMarketDataProvider, createFixtureProviders } from './provider'
import { tickSize } from './series'
import { asSymbol } from '@shared/primitives'

const NOW = Date.UTC(2026, 5, 15, 14, 37, 12)
const now = (): number => NOW
const ADDRESS = '0x1234567890AbCdEf1234567890aBcDeF12345678'

afterEach(() => {
  vi.useRealTimers()
})

describe('FixtureMarketDataProvider', () => {
  const market = new FixtureMarketDataProvider({ now })

  it('reports the venue it stands in for', () => {
    // Not a `fixture` venue of its own: Venue is a closed union the workspace
    // protocol narrows on, and widening it would leak the double into saved
    // desks and into the agent's action space.
    expect(market.venue).toBe('hyperliquid')
  })

  it('returns a coherent snapshot', async () => {
    const snapshot = await market.getMarketSnapshot(asSymbol('BTC'))
    expect(snapshot.symbol).toBe('BTC')
    expect(snapshot.quote.price).toBeGreaterThan(0)
    // changePct24h must be derivable from the two prices it claims to compare.
    expect(snapshot.quote.changePct24h).toBeCloseTo(
      snapshot.quote.price / snapshot.quote.prevDayPrice - 1,
      6,
    )
    expect(snapshot.funding.annualizedRate).toBeCloseTo(
      snapshot.funding.rate * 24 * 365,
      8,
    )
    expect(snapshot.openInterest.openInterestUsd).toBeGreaterThan(0)
  })

  it('returns a book with a real spread and sorted sides', async () => {
    const book = await market.getOrderBook(asSymbol('SOL'))
    expect(book.bids[0]!.price).toBeLessThan(book.asks[0]!.price)
    expect(book.spread).toBeGreaterThan(0)
    expect(book.spreadBps).toBeGreaterThan(0)

    for (let i = 1; i < book.bids.length; i++) {
      expect(book.bids[i]!.price).toBeLessThan(book.bids[i - 1]!.price)
      expect(book.asks[i]!.price).toBeGreaterThan(book.asks[i - 1]!.price)
    }
    // Half a tick, not a decimal place. `mid` is quantized to the symbol's
    // quote decimals, and the touch prices are exactly one tick apart, so their
    // true average is ALWAYS a half-tick that has to round somewhere — for SOL
    // that is precisely the 0.0005 a `toBeCloseTo(…, 3)` sits on the boundary
    // of. Asserting the tick says what the book actually promises.
    const touchAverage = (book.bids[0]!.price + book.asks[0]!.price) / 2
    // The float slack is not decoration: a half-tick is exactly the quantity a
    // binary double cannot hold here, so the difference comes back as
    // 0.0005000000000165983 rather than 0.0005.
    expect(Math.abs(book.mid - touchAverage)).toBeLessThanOrEqual(tickSize(asSymbol('SOL')) / 2 + 1e-9)
  })

  it('honours the candle limit', async () => {
    const candles = await market.getCandles(asSymbol('ETH'), '1m', { limit: 7 })
    expect(candles).toHaveLength(7)
  })

  it('publishes hourly funding history, oldest first', async () => {
    const points = await market.getFundingHistory(asSymbol('BTC'), 24 * 3_600_000)
    expect(points.length).toBeGreaterThan(20)
    for (let i = 1; i < points.length; i++) {
      expect(points[i]!.time).toBeGreaterThan(points[i - 1]!.time)
    }
  })

  it('lists every symbol the app knows about', async () => {
    expect(await market.listSymbols()).toEqual(['BTC', 'ETH', 'SOL'])
  })

  it('pushes on subscribe and stops on unsubscribe', () => {
    vi.useFakeTimers()
    const provider = new FixtureMarketDataProvider()
    const received: unknown[] = []

    const sub = provider.subscribeMarketSnapshot(asSymbol('BTC'), (s) => received.push(s))
    // The first value is synchronous: a window must have something to render
    // on its first frame.
    expect(received).toHaveLength(1)

    vi.advanceTimersByTime(3_000)
    expect(received.length).toBeGreaterThan(1)

    const seen = received.length
    sub.unsubscribe()
    sub.unsubscribe() // idempotent, per the Subscription contract
    vi.advanceTimersByTime(5_000)
    expect(received).toHaveLength(seen)

    provider.dispose()
  })

  it('streams only the current bar on a candle feed', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const provider = new FixtureMarketDataProvider()
    const bars: { time: number }[] = []

    const sub = provider.subscribeCandles(asSymbol('BTC'), '15m', (bar) => bars.push(bar))
    vi.advanceTimersByTime(4_000)
    sub.unsubscribe()
    provider.dispose()

    // Every bar in a four-second window is the same open time, re-sent — which
    // is what the registry's merge-by-open-time behaviour exists to handle.
    expect(new Set(bars.map((b) => b.time)).size).toBe(1)
  })

  it('stops every interval on dispose', () => {
    vi.useFakeTimers()
    const provider = new FixtureMarketDataProvider()
    const received: unknown[] = []
    provider.subscribeOrderBook(asSymbol('BTC'), (b) => received.push(b))
    provider.subscribeTrades(asSymbol('BTC'), (t) => received.push(t))

    const seen = received.length
    provider.dispose()
    vi.advanceTimersByTime(10_000)
    expect(received).toHaveLength(seen)
  })
})

describe('FixtureAccountProvider', () => {
  const account = new FixtureAccountProvider({ now })

  it('returns summary and positions from the same instant', async () => {
    const state = await account.getAccountState(ADDRESS)
    expect(state.positions.length).toBeGreaterThan(0)
    expect(state.summary.ts).toBe(NOW)
    // The summary must describe the positions it shipped with, not a
    // separately-computed book.
    const notional = state.positions.reduce((sum, p) => sum + p.notionalUsd, 0)
    expect(state.summary.totalNotionalPosition).toBeCloseTo(notional, 1)
  })

  it('normalizes the address it echoes back', async () => {
    const state = await account.getAccountState(ADDRESS)
    expect(state.summary.address).toBe(ADDRESS.toLowerCase())
  })

  it('computes PnL against the mark it reports', async () => {
    const positions = await account.getPositions(ADDRESS)
    for (const position of positions) {
      const direction = position.side === 'long' ? 1 : -1
      const expected =
        (position.markPrice - position.entryPrice!) * position.size * direction
      expect(position.unrealizedPnl).toBeCloseTo(expected, 1)
    }
  })

  it('leaves a cross position without a liquidation price', async () => {
    const positions = await account.getPositions(ADDRESS)
    const cross = positions.find((p) => p.marginMode === 'cross')
    const isolated = positions.find((p) => p.marginMode === 'isolated')
    // A cross position with account equity behind it genuinely has none, and 0
    // would render as "about to be liquidated".
    expect(cross?.liquidationPrice).toBeNull()
    expect(isolated?.liquidationPrice).toBeGreaterThan(0)
  })

  it('covers both sides of the book, so a window renders both', async () => {
    const sides = new Set((await account.getPositions(ADDRESS)).map((p) => p.side))
    expect(sides).toEqual(new Set(['long', 'short']))
  })
})

describe('the hub with fixture providers', () => {
  it('serves a subscription through the real registry', async () => {
    const hub = createProviderHub(createFixtureProviders())
    const states: { status: string; id: string }[] = []
    const client = hub.connect((state) => states.push(state))

    client.subscribe({ kind: 'snapshot', symbol: asSymbol('BTC') })

    // The registry replays synchronously at subscribe time, then the feed opens.
    expect(states[0]!.id).toBe('snapshot:BTC')
    await vi.waitFor(() => expect(states.some((s) => s.status === 'live')).toBe(true))
    expect(hub.activeKeys()).toEqual(['snapshot:BTC'])

    client.dispose()
    expect(hub.activeKeys()).toEqual([])
    hub.dispose()
  })

  it('answers a one-shot fetch', async () => {
    const hub = createProviderHub(createFixtureProviders())
    const result = await hub.fetch({ kind: 'candles', symbol: asSymbol('ETH'), timeframe: '1h', limit: 5 })
    expect(result.kind).toBe('candles')
    if (result.kind === 'candles') expect(result.candles).toHaveLength(5)
    hub.dispose()
  })
})
