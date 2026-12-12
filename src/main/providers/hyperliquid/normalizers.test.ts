// Normalizer tests, run against responses actually recorded from
// api.hyperliquid.xyz (see __fixtures__/). Offline and deterministic: no fetch,
// no socket, no Date.now — a timestamp is always passed in.

import { describe, expect, it } from 'vitest'
import metaAndAssetCtxsFixture from './__fixtures__/metaAndAssetCtxs.json'
import candlesFixture from './__fixtures__/candleSnapshot-btc-15m.json'
import bookFixture from './__fixtures__/l2Book-btc.json'
import fundingHistoryFixture from './__fixtures__/fundingHistory-btc.json'
import clearinghouseFixture from './__fixtures__/clearinghouseState.json'
import midsFixture from './__fixtures__/allMids.json'
import wsTradesFixture from './__fixtures__/ws-trades-btc.json'
import wsCandleFixture from './__fixtures__/ws-candle-btc-1m.json'
import wsActiveAssetCtxFixture from './__fixtures__/ws-activeAssetCtx.json'
import {
  allMidsSchema,
  candleSchema,
  candleSnapshotSchema,
  clearinghouseStateSchema,
  fundingHistorySchema,
  l2BookSchema,
  metaAndAssetCtxsSchema,
  wsActiveAssetCtxSchema,
  wsTradesSchema,
} from './schemas'
import {
  FUNDING_INTERVAL_HOURS,
  normalizeAccountState,
  normalizeCandle,
  normalizeCandles,
  normalizeFunding,
  normalizeFundingHistory,
  normalizeMarketSnapshot,
  normalizeMids,
  normalizeOpenInterest,
  normalizeOrderBook,
  normalizeQuote,
  normalizeTrade,
  normalizeTrades,
  toHyperliquidInterval,
  toSymbol,
} from './normalizers'
import { ProviderError } from '../types'
import { asSymbol } from '@shared/primitives'

const TS = 1_700_000_000_000

/** Parse a fixture the way the client does, so a fixture that drifts from the
 *  schema fails here rather than silently skipping validation. */
function contextFor(name: string) {
  const [meta, contexts] = metaAndAssetCtxsSchema.parse(metaAndAssetCtxsFixture)
  const index = meta.universe.findIndex((asset) => asset.name === name)
  const context = contexts[index]
  if (context === undefined) throw new Error(`fixture has no ${name}`)
  return context
}

describe('wire parsing', () => {
  it('parses every recorded response against its schema', () => {
    expect(() => metaAndAssetCtxsSchema.parse(metaAndAssetCtxsFixture)).not.toThrow()
    expect(() => candleSnapshotSchema.parse(candlesFixture)).not.toThrow()
    expect(() => l2BookSchema.parse(bookFixture)).not.toThrow()
    expect(() => fundingHistorySchema.parse(fundingHistoryFixture)).not.toThrow()
    expect(() => clearinghouseStateSchema.parse(clearinghouseFixture)).not.toThrow()
    expect(() => allMidsSchema.parse(midsFixture)).not.toThrow()
    expect(() => wsTradesSchema.parse(wsTradesFixture.data)).not.toThrow()
    expect(() => candleSchema.parse(wsCandleFixture.data)).not.toThrow()
    expect(() => wsActiveAssetCtxSchema.parse(wsActiveAssetCtxFixture.data)).not.toThrow()
  })

  it('turns every decimal string into a number', () => {
    const ctx = contextFor('BTC')
    for (const value of [ctx.markPx, ctx.oraclePx, ctx.funding, ctx.openInterest, ctx.dayNtlVlm]) {
      expect(typeof value).toBe('number')
    }
  })

  it('pairs universe and contexts positionally, not alphabetically', () => {
    // SOL sits at index 3 in the recorded universe, behind ATOM. Reading it as
    // "the third symbol we care about" would show ATOM's funding under SOL.
    const sol = normalizeMarketSnapshot(asSymbol('SOL'), contextFor('SOL'), TS)
    const atom = contextFor('ATOM')
    expect(sol.quote.markPrice).not.toBe(atom.markPx)
    expect(sol.quote.markPrice).toBeGreaterThan(10)
  })
})

describe('normalizeQuote', () => {
  it('derives the 24h change from the previous day price', () => {
    const ctx = contextFor('BTC')
    const quote = normalizeQuote(asSymbol('BTC'), ctx, TS)

    expect(quote.symbol).toBe('BTC')
    expect(quote.venue).toBe('hyperliquid')
    expect(quote.price).toBe(ctx.midPx)
    expect(quote.change24h).toBeCloseTo(ctx.midPx! - ctx.prevDayPx, 6)
    expect(quote.changePct24h).toBeCloseTo(quote.change24h / ctx.prevDayPx, 12)
    expect(quote.ts).toBe(TS)
  })

  it('falls back to the mark price when the book has no mid', () => {
    const quote = normalizeQuote(asSymbol('BTC'), { ...contextFor('BTC'), midPx: null }, TS)
    expect(quote.price).toBe(quote.markPrice)
  })

  it('reports a flat change rather than dividing by a zero previous day', () => {
    const quote = normalizeQuote(asSymbol('BTC'), { ...contextFor('BTC'), prevDayPx: 0 }, TS)
    expect(quote.changePct24h).toBe(0)
    expect(Number.isFinite(quote.changePct24h)).toBe(true)
  })
})

describe('normalizeFunding', () => {
  it('annualizes at Hyperliquid’s hourly interval', () => {
    const funding = normalizeFunding(asSymbol('BTC'), contextFor('BTC'), TS)

    expect(funding.intervalHours).toBe(FUNDING_INTERVAL_HOURS)
    expect(funding.intervalHours).toBe(1)
    // 0.00125% per hour is the venue's baseline rate: ~10.95% a year.
    expect(funding.rate).toBeCloseTo(0.0000125, 10)
    expect(funding.annualizedRate).toBeCloseTo(0.0000125 * 24 * 365, 8)
  })

  it('keeps the premium as published, including its sign', () => {
    const funding = normalizeFunding(asSymbol('BTC'), contextFor('BTC'), TS)
    expect(funding.premium).toBeCloseTo(contextFor('BTC').premium!, 10)
  })
})

describe('normalizeOpenInterest', () => {
  it('values base-unit open interest at the mark', () => {
    const ctx = contextFor('BTC')
    const oi = normalizeOpenInterest(asSymbol('BTC'), ctx, TS)

    expect(oi.openInterest).toBe(ctx.openInterest)
    expect(oi.openInterestUsd).toBeCloseTo(ctx.openInterest * ctx.markPx, 2)
  })
})

describe('candles', () => {
  it('keys bars on open time, not close time', () => {
    const raw = candleSnapshotSchema.parse(candlesFixture)
    const candles = normalizeCandles(raw)

    expect(candles).toHaveLength(raw.length)
    expect(candles[0]!.time).toBe(raw[0]!.t)
    expect(candles[0]!.time).not.toBe(raw[0]!.T)
    expect(candles[0]!.open).toBe(raw[0]!.o)
    expect(candles[0]!.close).toBe(raw[0]!.c)
  })

  it('returns bars in ascending time order regardless of input order', () => {
    const raw = candleSnapshotSchema.parse(candlesFixture)
    const shuffled = [...raw].reverse()
    const times = normalizeCandles(shuffled).map((c) => c.time)

    expect(times).toEqual([...times].sort((a, b) => a - b))
  })

  it('normalizes a single live bar the same way as a snapshot bar', () => {
    const bar = normalizeCandle(candleSchema.parse(wsCandleFixture.data))
    expect(bar.time).toBe(wsCandleFixture.data.t)
    expect(bar.high).toBeGreaterThanOrEqual(bar.low)
  })
})

describe('normalizeOrderBook', () => {
  const book = normalizeOrderBook(l2BookSchema.parse(bookFixture), TS)

  it('orders bids descending and asks ascending', () => {
    expect(book.bids.map((l) => l.price)).toEqual(
      [...book.bids.map((l) => l.price)].sort((a, b) => b - a),
    )
    expect(book.asks.map((l) => l.price)).toEqual(
      [...book.asks.map((l) => l.price)].sort((a, b) => a - b),
    )
  })

  it('derives mid, spread and spread in bps', () => {
    const bestBid = book.bids[0]!.price
    const bestAsk = book.asks[0]!.price

    expect(book.mid).toBeCloseTo((bestBid + bestAsk) / 2, 8)
    expect(book.spread).toBeCloseTo(bestAsk - bestBid, 8)
    // Rounded to 2dp, not raw: the fixture venue rounds, so a raw value here is
    // two providers publishing different numbers for the same book. `toBe`
    // rather than `toBeCloseTo` — the rounding IS the assertion.
    expect(book.spreadBps).toBe(Math.round((book.spread / book.mid) * 10_000 * 100) / 100)
  })

  it('uses the venue timestamp over the local clock', () => {
    // A local clock later than the venue's: the venue wins, because it knows
    // when the book was true and we only know when we parsed it.
    const later = normalizeOrderBook(l2BookSchema.parse(bookFixture), bookFixture.time + 5_000)
    expect(later.ts).toBe(bookFixture.time)
  })

  it('never reports a book stamped in the future', () => {
    // Live Hyperliquid stamped a book 0.8s ahead of local time. Passing that
    // through makes `now - book.ts` negative, so any age or staleness check
    // reads a fresh book as impossible rather than as fresh.
    const local = bookFixture.time - 800
    expect(normalizeOrderBook(l2BookSchema.parse(bookFixture), local).ts).toBe(local)
  })

  it('truncates to the requested depth', () => {
    const shallow = normalizeOrderBook(l2BookSchema.parse(bookFixture), TS, 3)
    expect(shallow.bids).toHaveLength(3)
    expect(shallow.asks).toHaveLength(3)
    expect(shallow.bids[0]).toEqual(book.bids[0])
  })

  it('stays finite on a one-sided book instead of producing NaN', () => {
    const parsed = l2BookSchema.parse(bookFixture)
    const oneSided = normalizeOrderBook({ ...parsed, levels: [parsed.levels[0], []] }, TS)

    expect(Number.isFinite(oneSided.mid)).toBe(true)
    expect(oneSided.spread).toBe(0)
    expect(oneSided.asks).toHaveLength(0)
  })

  it('rejects a book for a coin no feed key could carry', () => {
    // It used to reject DOGE, on the grounds that DOGE was outside the
    // original three-member set. There is no such set now, so the
    // check is the shape one — and DOGE is a market like any other.
    const parsed = l2BookSchema.parse(bookFixture)
    expect(() => normalizeOrderBook({ ...parsed, coin: 'PURR/USDC' }, TS)).toThrow(ProviderError)
    expect(() => normalizeOrderBook({ ...parsed, coin: 'DOGE' }, TS)).not.toThrow()
  })
})

describe('trades', () => {
  const raw = wsTradesSchema.parse(wsTradesFixture.data)

  it('maps B to a buy aggressor and A to a sell', () => {
    expect(normalizeTrade({ ...raw[0]!, side: 'B' })!.side).toBe('buy')
    expect(normalizeTrade({ ...raw[0]!, side: 'A' })!.side).toBe('sell')
  })

  it('gives distinct ids to prints that share a block hash', () => {
    const trades = normalizeTrades(raw)
    const hashes = new Set(raw.map((t) => t.hash))
    const ids = new Set(trades.map((t) => t.id))

    // The recorded batch has fills sharing one hash — keying on the hash would
    // collapse them, which is the whole reason `tid` is the id.
    expect(hashes.size).toBeLessThan(raw.length)
    expect(ids.size).toBe(trades.length)
  })

  it('drops a print it could not key, and keeps the rest of the batch', () => {
    // One socket multiplexes coins we never asked for, and one unusable ticker
    // must not kill the stream. DOGE is now kept — it is a market — while a
    // spot pair is not, because `candles:${symbol}:${tf}` cannot carry a slash.
    const spot = [...raw, { ...raw[0]!, coin: 'PURR/USDC' }]
    expect(normalizeTrades(spot)).toHaveLength(raw.length)

    const doge = [...raw, { ...raw[0]!, coin: 'DOGE' }]
    expect(normalizeTrades(doge)).toHaveLength(raw.length + 1)
  })
})

describe('funding history', () => {
  it('returns time/rate points, oldest first', () => {
    const points = normalizeFundingHistory(fundingHistorySchema.parse(fundingHistoryFixture))

    expect(points).toHaveLength(fundingHistoryFixture.length)
    expect(points.map((p) => p.time)).toEqual([...points.map((p) => p.time)].sort((a, b) => a - b))
    expect(typeof points[0]!.rate).toBe('number')
  })

  it('spaces points one funding interval apart', () => {
    const points = normalizeFundingHistory(fundingHistorySchema.parse(fundingHistoryFixture))
    const gapHours = (points[1]!.time - points[0]!.time) / 3_600_000

    expect(Math.round(gapHours)).toBe(FUNDING_INTERVAL_HOURS)
  })
})

describe('mids', () => {
  // This used to assert the record was NARROWED to ['BTC','ETH','SOL'] — the
  // old three-member universe filtering a venue-wide response. There is no such
  // list to filter against any more, so the assertion inverts: every
  // well-formed ticker the venue sent survives, including the two the old set
  // used to discard.
  it('keeps every well-formed ticker the venue sent', () => {
    const mids = normalizeMids(allMidsSchema.parse(midsFixture))

    expect(Object.keys(mids).sort()).toEqual(['ATOM', 'AVAX', 'BTC', 'ETH', 'SOL'])
    expect(typeof mids[asSymbol('BTC')]).toBe('number')
  })

  it('drops a ticker it could not key a feed on, and keeps the rest', () => {
    // `feedKeyId` builds `candles:${symbol}:${timeframe}`, so a coin carrying
    // the separator would collide two feeds into one key. One unusable ticker
    // must not cost us the other three hundred.
    const mids = normalizeMids({ BTC: 1, 'PURR/USDC': 2, '@107': 3 })

    expect(Object.keys(mids)).toEqual(['BTC'])
  })
})

describe('account', () => {
  const state = normalizeAccountState(
    '0xABCdef0123456789abcdef0123456789ABCDEF01',
    clearinghouseStateSchema.parse(clearinghouseFixture),
    TS,
  )

  it('lower-cases the address so one wallet is one cache key', () => {
    expect(state.summary.address).toBe('0xabcdef0123456789abcdef0123456789abcdef01')
  })

  it('reads the summary without leaking wire field names', () => {
    expect(state.summary.accountValue).toBeCloseTo(3_200_997.5617570002, 4)
    expect(state.summary.totalNotionalPosition).toBeCloseTo(4_280_947.2742870003, 4)
    expect(state.summary.maintenanceMarginUsed).toBeCloseTo(42_809.472662, 4)
    expect(state.summary.ts).toBe(clearinghouseFixture.time)
  })

  it('keeps every position the venue reports, not a hand-picked three', () => {
    // The recorded account also holds ATOM and DYDX. Both used to be discarded
    // for being outside the old three-member set; both are markets, and a positions window
    // that silently omitted two of a trader's lots was showing a false book.
    expect(state.positions.map((p) => p.symbol).sort()).toEqual(['ATOM', 'BTC', 'DYDX', 'ETH'])
  })

  it('moves direction out of the size sign and into side', () => {
    const btc = state.positions.find((p) => p.symbol === 'BTC')!
    expect(btc.side).toBe('long')
    expect(btc.size).toBeGreaterThan(0)
  })

  it('reads a short as a positive size with side short', () => {
    const raw = clearinghouseStateSchema.parse(clearinghouseFixture)
    const short = {
      ...raw,
      assetPositions: raw.assetPositions.map((entry) =>
        entry.position.coin === 'BTC'
          ? { ...entry, position: { ...entry.position, szi: -entry.position.szi } }
          : entry,
      ),
    }
    const btc = normalizeAccountState('0x' + '1'.repeat(40), short, TS).positions.find(
      (p) => p.symbol === 'BTC',
    )!

    expect(btc.side).toBe('short')
    expect(btc.size).toBeGreaterThan(0)
  })

  it('derives a mark price consistent with the notional the venue sent', () => {
    const btc = state.positions.find((p) => p.symbol === 'BTC')!
    expect(btc.markPrice * btc.size).toBeCloseTo(btc.notionalUsd, 6)
  })

  it('keeps an absent liquidation price null rather than zero', () => {
    // A cross position with ample equity has none, and 0 would read as
    // "liquidation imminent" in the positions window.
    const btc = state.positions.find((p) => p.symbol === 'BTC')!
    expect(btc.liquidationPrice).toBeNull()
  })

  it('drops flat rows the venue still lists', () => {
    const raw = clearinghouseStateSchema.parse(clearinghouseFixture)
    const flat = {
      ...raw,
      assetPositions: raw.assetPositions.map((entry) =>
        entry.position.coin === 'ETH'
          ? { ...entry, position: { ...entry.position, szi: 0 } }
          : entry,
      ),
    }
    expect(normalizeAccountState('0x' + '2'.repeat(40), flat, TS).positions.map((p) => p.symbol))
      .not.toContain('ETH')
  })

  it('defaults a missing maintenance margin to zero rather than NaN', () => {
    const raw = clearinghouseStateSchema.parse(clearinghouseFixture)
    const { crossMaintenanceMarginUsed: _dropped, ...rest } = raw
    const summary = normalizeAccountState('0x' + '3'.repeat(40), { ...rest, crossMaintenanceMarginUsed: null }, TS).summary

    expect(summary.maintenanceMarginUsed).toBe(0)
  })
})

describe('symbol and timeframe mapping', () => {
  it('accepts any well-formed ticker and refuses what a feed key cannot carry', () => {
    // It used to accept exactly BTC, ETH and SOL. What it checks now is SHAPE:
    // membership is a fact about the venue at 14:02 and lives in
    // `symbol-universe.ts`, not in a normalizer.
    expect(toSymbol('BTC')).toBe('BTC')
    expect(toSymbol('DOGE')).toBe('DOGE')

    // Case is NOT normalized: Hyperliquid lists `kPEPE`, where the `k` means
    // 1000x, and upper-casing it names a market the exchange does not have. So
    // `btc` is carried through as `btc` and matched by lookup, not rewritten.
    expect(toSymbol('kPEPE')).toBe('kPEPE')

    // Spot pairs and the venue's internal indices: out of scope, and unkeyable.
    expect(toSymbol('PURR/USDC')).toBeNull()
    expect(toSymbol('@107')).toBeNull()
    expect(toSymbol('')).toBeNull()
  })

  it('maps every timeframe to a venue interval', () => {
    expect(toHyperliquidInterval('15m')).toBe('15m')
    expect(toHyperliquidInterval('1d')).toBe('1d')
  })
})
