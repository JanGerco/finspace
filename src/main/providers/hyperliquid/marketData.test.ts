// The providers end-to-end, with a fake `fetch` replaying recorded responses.
// This is what catches a request built with the wrong body shape or a response
// wired to the wrong normalizer — the two failure modes the pure normalizer
// tests cannot see.

import { describe, expect, it, vi } from 'vitest'
import metaAndAssetCtxsFixture from './__fixtures__/metaAndAssetCtxs.json'
import candlesFixture from './__fixtures__/candleSnapshot-btc-15m.json'
import bookFixture from './__fixtures__/l2Book-btc.json'
import fundingHistoryFixture from './__fixtures__/fundingHistory-btc.json'
import clearinghouseFixture from './__fixtures__/clearinghouseState.json'
import wsActiveAssetCtxFixture from './__fixtures__/ws-activeAssetCtx.json'
import wsCandleFixture from './__fixtures__/ws-candle-btc-1m.json'
import wsTradesFixture from './__fixtures__/ws-trades-btc.json'
import wsBookFixture from './__fixtures__/ws-l2Book-btc.json'
import { HyperliquidMarketDataProvider } from './marketData'
import { HyperliquidAccountProvider } from './account'
import { HyperliquidRestClient, HyperliquidSocketClient, type VenueSocket } from './client'
import { ProviderError } from '../types'
import { stubVenueRest } from '../test/venue-stub'
import { asSymbol } from '@shared/primitives'

const NOW = 1_700_000_000_000

/** Replays a fixture per request `type`, and records the bodies sent — asserting
 *  on those is how a wrong request shape gets caught offline. */
function fakeRest(overrides: Record<string, unknown> = {}) {
  const bodies: Record<string, unknown>[] = []
  const byType: Record<string, unknown> = {
    ...overrides,
    metaAndAssetCtxs: overrides['metaAndAssetCtxs'] ?? metaAndAssetCtxsFixture,
    candleSnapshot: candlesFixture,
    l2Book: bookFixture,
    fundingHistory: fundingHistoryFixture,
    clearinghouseState: clearinghouseFixture,
  }
  const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    bodies.push(body)
    return {
      ok: true,
      status: 200,
      json: async () => byType[String(body.type)] ?? null,
    } as Response
  })
  return { bodies, rest: new HyperliquidRestClient({ fetchImpl: fetchImpl as unknown as typeof fetch }) }
}

class FakeSocket implements VenueSocket {
  static last: FakeSocket | null = null
  sent: string[] = []
  onOpen: (() => void) | null = null
  onMessage: ((payload: string) => void) | null = null
  onClose: (() => void) | null = null
  onError: ((error: unknown) => void) | null = null

  constructor() {
    FakeSocket.last = this
  }

  send(payload: string): void {
    this.sent.push(payload)
  }

  close(): void {}

  deliver(channel: string, data: unknown): void {
    this.onMessage?.(JSON.stringify({ channel, data }))
  }
}

function provider(overrides: Record<string, unknown> = {}) {
  const { bodies, rest } = fakeRest(overrides)
  const socket = new HyperliquidSocketClient({ createSocket: () => new FakeSocket() })
  return {
    bodies,
    market: new HyperliquidMarketDataProvider({ rest, socket, now: () => NOW }),
    openSocket: (): FakeSocket => {
      const s = FakeSocket.last!
      s.onOpen?.()
      return s
    },
  }
}

describe('HyperliquidMarketDataProvider — one-shot reads', () => {
  it('returns a snapshot whose quote, funding and OI all describe one symbol', async () => {
    const { market } = provider()
    const snapshot = await market.getMarketSnapshot(asSymbol('SOL'))

    expect(snapshot.symbol).toBe('SOL')
    expect(snapshot.quote.symbol).toBe('SOL')
    expect(snapshot.funding.symbol).toBe('SOL')
    expect(snapshot.openInterest.symbol).toBe('SOL')
    expect(snapshot.venue).toBe('hyperliquid')
  })

  it('spends one upstream call for quote, funding and OI together', async () => {
    const { bodies, market } = provider()
    await market.getMarketSnapshot(asSymbol('BTC'))

    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toEqual({ type: 'metaAndAssetCtxs' })
  })

  it('rejects a symbol the venue does not list', async () => {
    const emptyUniverse = new HyperliquidMarketDataProvider({
      rest: new HyperliquidRestClient({
        fetchImpl: (async () =>
          ({ ok: true, status: 200, json: async () => [{ universe: [] }, []] }) as Response) as unknown as typeof fetch,
      }),
      now: () => NOW,
    })

    const error = await emptyUniverse.getQuote(asSymbol('BTC')).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ProviderError)
    expect((error as ProviderError).kind).toBe('not-found')
    // Not retryable: a delisted symbol will still be delisted in 30 seconds.
    expect((error as ProviderError).retryable).toBe(false)
  })

  it('asks for candles with the venue interval and a window sized by the timeframe', async () => {
    const { bodies, market } = provider()
    await market.getCandles(asSymbol('BTC'), '15m', { limit: 10 })

    const req = bodies[0]!.req as Record<string, unknown>
    expect(bodies[0]!.type).toBe('candleSnapshot')
    expect(req.coin).toBe('BTC')
    expect(req.interval).toBe('15m')
    expect(req.endTime).toBe(NOW)
    // 10 bars of 15m — the window has to come from the timeframe, or a 1d chart
    // asks for 10 minutes of history.
    expect(req.startTime).toBe(NOW - 10 * 900_000)
  })

  it('returns normalized candles keyed on open time', async () => {
    const { market } = provider()
    const candles = await market.getCandles(asSymbol('BTC'), '15m')

    expect(candles).toHaveLength(candlesFixture.length)
    expect(candles[0]!.time).toBe(candlesFixture[0]!.t)
    expect(typeof candles[0]!.close).toBe('number')
  })

  it('returns exactly `limit` bars even though the venue window is inclusive', async () => {
    // `stubVenueRest` answers with the venue's real rule — every bar whose open
    // is in `[startTime, endTime]`, `startTime` snapped down to its bar — so a
    // window of 200 bar-widths hands back 201. That is what live Hyperliquid
    // did, and what the recorded 24-bar fixture cannot say.
    const market = new HyperliquidMarketDataProvider({
      rest: stubVenueRest({ now: NOW }),
      now: () => NOW,
    })

    const candles = await market.getCandles(asSymbol('BTC'), '15m', { limit: 200 })

    expect(candles).toHaveLength(200)
    // The surplus bar is dropped from the OLD end: the newest bar is the one a
    // chart is actually looking at, and losing it to a trim would be worse than
    // the off-by-one it fixes.
    expect(candles.at(-1)!.time).toBe(Math.floor(NOW / 900_000) * 900_000)
    expect(candles[0]!.time).toBe(candles.at(-1)!.time - 199 * 900_000)
  })

  it('trims to DEFAULT_CANDLE_LIMIT when the caller names no limit', async () => {
    const market = new HyperliquidMarketDataProvider({
      rest: stubVenueRest({ now: NOW }),
      now: () => NOW,
    })

    // Nothing asserts 500 as a good number — only that the default is spent the
    // same way an explicit limit is, rather than leaking the venue's extra bar.
    expect(await market.getCandles(asSymbol('BTC'), '1h')).toHaveLength(500)
  })

  it('returns the whole named range when the caller gives an explicit startTime', async () => {
    const market = new HyperliquidMarketDataProvider({
      rest: stubVenueRest({ now: NOW }),
      now: () => NOW,
    })

    // `CandleOptions` says `limit` is ignored once `startTime` is given: the
    // caller asked for a range, and trimming it to 5 would silently discard the
    // history they asked for. 50 bar-widths, both ends inclusive, is 51 bars.
    const candles = await market.getCandles(asSymbol('BTC'), '15m', {
      limit: 5,
      startTime: NOW - 50 * 900_000,
    })

    expect(candles).toHaveLength(51)
  })

  it('returns a book with derived mid and spread', async () => {
    const { bodies, market } = provider()
    const book = await market.getOrderBook(asSymbol('BTC'))

    expect(bodies[0]).toEqual({ type: 'l2Book', coin: 'BTC' })
    expect(book.bids.length).toBeGreaterThan(0)
    expect(book.spread).toBeGreaterThanOrEqual(0)
  })

  it('asks funding history for an explicit time range', async () => {
    const { bodies, market } = provider()
    await market.getFundingHistory(asSymbol('BTC'), 3_600_000)

    expect(bodies[0]).toEqual({
      type: 'fundingHistory',
      coin: 'BTC',
      startTime: NOW - 3_600_000,
      endTime: NOW,
    })
  })

  it('lists the whole perp universe, busiest first', async () => {
    const { market } = provider()

    // This used to assert `['BTC','ETH','SOL']` and called ATOM and AVAX "not
    // in SYMBOLS". They are markets, and this method is the source of truth now
    // rather than a validation helper that could only ever return
    // a subset of three.
    //
    // NOT sorted before comparing: the ORDER is the promise. `dayNtlVlm` in the
    // recorded response puts BTC first and ATOM last, and both the digit
    // hotkeys and the palette's resting rows read off exactly this sequence.
    expect(await market.listSymbols()).toEqual(['BTC', 'ETH', 'SOL', 'AVAX', 'ATOM'])
  })

  it('drops a delisted asset, and one whose name could not key a feed', async () => {
    /** An asset context carrying nothing but the volume this test is about. */
    const ctx = (dayNtlVlm: number): Record<string, unknown> => ({
      funding: '0',
      openInterest: '0',
      prevDayPx: '1',
      dayNtlVlm: String(dayNtlVlm),
      dayBaseVlm: '0',
      premium: '0',
      oraclePx: '1',
      markPx: '1',
      midPx: '1',
    })

    const { market } = provider({
      metaAndAssetCtxs: [
        {
          universe: [
            { name: 'BTC', szDecimals: 5, maxLeverage: 40 },
            { name: 'GONE', szDecimals: 2, maxLeverage: 10, isDelisted: true },
            // A spot pair: out of scope, and `candles:${symbol}:${tf}` could
            // not carry the slash even if it were not.
            { name: 'PURR/USDC', szDecimals: 2, maxLeverage: 10 },
          ],
        },
        [ctx(1_000), ctx(900), ctx(800)],
      ],
    })

    expect(await market.listSymbols()).toEqual(['BTC'])
  })

  it('breaks a volume tie by name, so the digit hotkeys do not reshuffle', async () => {
    const flat = (): Record<string, unknown> => ({
      funding: '0',
      openInterest: '0',
      prevDayPx: '1',
      dayNtlVlm: '0',
      dayBaseVlm: '0',
      premium: '0',
      oraclePx: '1',
      markPx: '1',
      midPx: '1',
    })

    const { market } = provider({
      metaAndAssetCtxs: [
        {
          universe: [
            { name: 'SUI', szDecimals: 2, maxLeverage: 10 },
            { name: 'HYPE', szDecimals: 2, maxLeverage: 10 },
            { name: 'ARB', szDecimals: 2, maxLeverage: 10 },
          ],
        },
        [flat(), flat(), flat()],
      ],
    })

    expect(await market.listSymbols()).toEqual(['ARB', 'HYPE', 'SUI'])
  })
})

describe('HyperliquidMarketDataProvider — live feeds', () => {
  it('normalizes a pushed asset context into a snapshot', async () => {
    const { market, openSocket } = provider()
    const seen: unknown[] = []
    market.subscribeMarketSnapshot(asSymbol('BTC'), (s) => seen.push(s))
    const socket = openSocket()

    socket.deliver('activeAssetCtx', wsActiveAssetCtxFixture.data)

    expect(seen).toHaveLength(1)
    const snapshot = seen[0] as { quote: { price: number }; funding: { intervalHours: number } }
    expect(snapshot.quote.price).toBeGreaterThan(0)
    expect(snapshot.funding.intervalHours).toBe(1)
  })

  it('accepts the candle channel’s bare object as well as an array', async () => {
    const { market, openSocket } = provider()
    const bars: { time: number }[] = []
    market.subscribeCandles(asSymbol('BTC'), '1m', (bar) => bars.push(bar))
    const socket = openSocket()

    socket.deliver('candle', wsCandleFixture.data)
    socket.deliver('candle', [wsCandleFixture.data])

    expect(bars).toHaveLength(2)
    expect(bars[0]!.time).toBe(wsCandleFixture.data.t)
  })

  it('delivers trades in the batch the exchange sent them in', async () => {
    const { market, openSocket } = provider()
    const batches: unknown[][] = []
    market.subscribeTrades(asSymbol('BTC'), (trades) => batches.push(trades))
    const socket = openSocket()

    socket.deliver('trades', wsTradesFixture.data)

    expect(batches).toHaveLength(1)
    expect(batches[0]).toHaveLength(wsTradesFixture.data.length)
  })

  it('normalizes a pushed book the same way as a fetched one', async () => {
    const { market, openSocket } = provider()
    const books: { mid: number; symbol: string }[] = []
    market.subscribeOrderBook(asSymbol('BTC'), (b) => books.push(b))
    const socket = openSocket()

    socket.deliver('l2Book', wsBookFixture.data)

    expect(books[0]!.symbol).toBe('BTC')
    expect(books[0]!.mid).toBeGreaterThan(0)
  })

  it('unsubscribing stops delivery', async () => {
    const { market, openSocket } = provider()
    const seen: unknown[] = []
    const sub = market.subscribeOrderBook(asSymbol('BTC'), (b) => seen.push(b))
    const socket = openSocket()

    sub.unsubscribe()
    socket.deliver('l2Book', wsBookFixture.data)

    expect(seen).toHaveLength(0)
  })
})

describe('HyperliquidAccountProvider', () => {
  it('looks an account up by public address and nothing else', async () => {
    const { bodies, rest } = fakeRest()
    const account = new HyperliquidAccountProvider({ rest, now: () => NOW })

    await account.getAccountState('0x010461C14E146ac35Fe42271BDC1134EE31C703A')

    // Lower-cased, and the only field sent besides the request type: no key,
    // no signature, no nonce.
    expect(bodies[0]).toEqual({
      type: 'clearinghouseState',
      user: '0x010461c14e146ac35fe42271bdc1134ee31c703a',
    })
  })

  it('returns summary and positions from the same instant', async () => {
    const { rest } = fakeRest()
    const account = new HyperliquidAccountProvider({ rest, now: () => NOW })

    const state = await account.getAccountState('0x' + '1'.repeat(40))

    expect(state.summary.accountValue).toBeGreaterThan(0)
    // Four, not two: the recorded account holds ATOM and DYDX as well, and both
    // are markets now. A positions window that omitted a trader's lots because
    // a tuple in `primitives.ts` had not heard of them was showing a false book.
    expect(state.positions.map((p) => p.symbol).sort()).toEqual(['ATOM', 'BTC', 'DYDX', 'ETH'])
    expect(state.summary.ts).toBe(clearinghouseFixture.time)
  })

  it('rejects a malformed address before it reaches the network', async () => {
    const fetchImpl = vi.fn()
    const account = new HyperliquidAccountProvider({
      rest: new HyperliquidRestClient({ fetchImpl: fetchImpl as unknown as typeof fetch }),
    })

    const error = await account.getAccountState('not-an-address').catch((e: unknown) => e)

    expect((error as ProviderError).kind).toBe('data')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
