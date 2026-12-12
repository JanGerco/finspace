// What has to be true of the synthetic series.
//
// These are not tests of a market model — there is no model. They pin the four
// properties every window silently depends on: it is deterministic, it is
// self-consistent across timeframes, bars are well-formed, and the current bar
// grows rather than jumping.

import { describe, expect, it } from 'vitest'
import { TIMEFRAME_MS } from '@shared/models/market'
import {
  barOpenTime,
  candleAt,
  candleSeries,
  fundingRateAt,
  levelSize,
  openInterestAt,
  priceAt,
  FIXTURE_ANCHOR_PRICE,
  FIXTURE_SYMBOLS,
} from './series'
import { asSymbol, type Symbol } from '@shared/primitives'

/** A fixed instant, so every assertion below is about the series rather than
 *  about what time the suite happened to run. */
const NOW = Date.UTC(2026, 5, 15, 14, 37, 12)

describe('priceAt', () => {
  it('is deterministic', () => {
    expect(priceAt(asSymbol('BTC'), NOW)).toBe(priceAt(asSymbol('BTC'), NOW))
  })

  it('stays within a plausible band of its anchor over a year', () => {
    // Relative to the anchor, because that is what the test's own name claims.
    // It used to read `> 50_000` and `< 250_000`, which were sane numbers
    // against a 112k BTC and quietly became a DIFFERENT test the moment the
    // anchor moved to 80k: the lower bound went from comfortable to a couple of
    // thousand off the path's floor, and the upper one stopped asserting
    // anything at all. Absolute dollars in an assertion about a band around a
    // configurable level is the bug, not the numbers that were chosen.
    //
    // Half to double is the band `TREND_AMPLITUDE` promises with room for the
    // fast terms on top: at 0.45 the trend alone cannot leave x0.64..x1.57, and
    // BTC's lived year here is x0.73..x1.25 sampled weekly. So this still fails
    // for anyone who pushes the amplitude past ln 2, which is the point — the
    // band is what an anchor is FOR. BTC only, deliberately: `VOL` widens SOL's
    // bound past double by design, and asserting the same band on it would be
    // asserting that SOL is not the volatile one.
    const anchor = FIXTURE_ANCHOR_PRICE.BTC
    for (let day = 0; day < 365; day += 7) {
      const price = priceAt(asSymbol('BTC'), NOW + day * 86_400_000)
      expect(price).toBeGreaterThan(anchor * 0.5)
      expect(price).toBeLessThan(anchor * 2)
    }
  })

  it('gives each symbol its own path', () => {
    const btc = priceAt(asSymbol('BTC'), NOW) / priceAt(asSymbol('BTC'), NOW - 86_400_000)
    const sol = priceAt(asSymbol('SOL'), NOW) / priceAt(asSymbol('SOL'), NOW - 86_400_000)
    expect(btc).not.toBeCloseTo(sol, 4)
  })

  it('moves continuously — no jump between adjacent seconds', () => {
    const a = priceAt(asSymbol('ETH'), NOW)
    const b = priceAt(asSymbol('ETH'), NOW + 1000)
    expect(Math.abs(b / a - 1)).toBeLessThan(0.001)
  })
})

describe('candleAt', () => {
  it('produces well-formed bars', () => {
    for (const symbol of FIXTURE_SYMBOLS) {
      const bar = candleAt(symbol, '15m', barOpenTime('15m', NOW) - TIMEFRAME_MS['15m'], NOW)
      expect(bar.high).toBeGreaterThanOrEqual(Math.max(bar.open, bar.close))
      expect(bar.low).toBeLessThanOrEqual(Math.min(bar.open, bar.close))
      expect(bar.volume).toBeGreaterThan(0)
      expect(bar.time % TIMEFRAME_MS['15m']).toBe(0)
    }
  })

  it('opens a bar where the price path is at its open time', () => {
    const openTime = barOpenTime('1h', NOW)
    const bar = candleAt(asSymbol('BTC'), '1h', openTime, NOW)
    expect(bar.open).toBeCloseTo(priceAt(asSymbol('BTC'), openTime), 0)
  })

  it('grows the current bar rather than replacing it', () => {
    const openTime = barOpenTime('1h', NOW)
    const early = candleAt(asSymbol('BTC'), '1h', openTime, openTime + 60_000)
    const later = candleAt(asSymbol('BTC'), '1h', openTime, openTime + 30 * 60_000)

    // Same bar: the open never moves, and the range only ever widens.
    expect(later.open).toBe(early.open)
    expect(later.high).toBeGreaterThanOrEqual(early.high)
    expect(later.low).toBeLessThanOrEqual(early.low)
  })

  it('agrees across timeframes — a 1h bar contains its four 15m bars', () => {
    // The whole point of deriving everything from one price function: a desk
    // showing 15m beside 1h must not show two different markets.
    const hourOpen = barOpenTime('1h', NOW - 4 * TIMEFRAME_MS['1h'])
    const hour = candleAt(asSymbol('BTC'), '1h', hourOpen, NOW)
    const quarters = [0, 1, 2, 3].map((i) =>
      candleAt(asSymbol('BTC'), '15m', hourOpen + i * TIMEFRAME_MS['15m'], NOW),
    )

    expect(quarters[0]!.open).toBe(hour.open)
    expect(Math.max(...quarters.map((q) => q.high))).toBeGreaterThanOrEqual(hour.high * 0.999)
    expect(Math.min(...quarters.map((q) => q.low))).toBeLessThanOrEqual(hour.low * 1.001)
  })
})

describe('candleSeries', () => {
  it('returns `limit` bars, oldest first, one span apart', () => {
    const bars = candleSeries(asSymbol('ETH'), '5m', 50, NOW)
    expect(bars).toHaveLength(50)
    for (let i = 1; i < bars.length; i++) {
      expect(bars[i]!.time - bars[i - 1]!.time).toBe(TIMEFRAME_MS['5m'])
    }
    expect(bars.at(-1)!.time).toBe(barOpenTime('5m', NOW))
  })

  it('is stable across calls — a refetch does not redraw history', () => {
    const first = candleSeries(asSymbol('SOL'), '1h', 24, NOW)
    const second = candleSeries(asSymbol('SOL'), '1h', 24, NOW)
    expect(second).toEqual(first)
  })
})

describe('derivatives', () => {
  it('keeps funding inside the venue-plausible band', () => {
    for (let hour = 0; hour < 24 * 30; hour += 6) {
      const rate = fundingRateAt(asSymbol('BTC'), NOW + hour * 3_600_000)
      // 0.02%/h is roughly 175% annualized — the hot end of a real venue, and
      // the point past which the number reads as broken rather than as fake.
      expect(Math.abs(rate)).toBeLessThanOrEqual(0.0002)
    }
  })

  it('sits near the venue baseline most of the time', () => {
    const rates = Array.from({ length: 200 }, (_, i) =>
      Math.abs(fundingRateAt(asSymbol('BTC'), NOW + i * 3_600_000) * 24 * 365),
    ).sort((a, b) => a - b)
    // Median annualized funding under 50%: elevated days happen, but an
    // ordinary hour should not read like a squeeze.
    expect(rates[Math.floor(rates.length / 2)]).toBeLessThan(0.5)
  })

  it('keeps open interest positive and drifting', () => {
    const a = openInterestAt(asSymbol('ETH'), NOW)
    const b = openInterestAt(asSymbol('ETH'), NOW + 12 * 3_600_000)
    expect(a).toBeGreaterThan(0)
    expect(a).not.toBe(b)
  })
})

describe('order book levels', () => {
  // Two levels compared directly is the wrong assertion now that the ladder is
  // deliberately ragged: a hole at level 20 beside a wall at level 0 is a book
  // this fixture is SUPPOSED to be able to produce, and a test that forbids it
  // is a test that forbids the feature. The shape is a property of the ladder,
  // so it is asserted over the ladder.
  const ladder = (side: 'bid' | 'ask'): number[] =>
    Array.from({ length: 24 }, (_, i) => levelSize(asSymbol('BTC'), side, i, NOW))

  const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length

  it('thickens away from the touch', () => {
    const sizes = ladder('bid')
    expect(mean(sizes.slice(16))).toBeGreaterThan(mean(sizes.slice(0, 8)))
  })

  it('is ragged rather than a smooth envelope', () => {
    // A real ladder has levels a market order falls through. The windows have
    // to render that case, so the fixture has to produce it: across both sides
    // and 24 levels, at least one level is a fraction of its neighbours.
    const sizes = [...ladder('bid'), ...ladder('ask')]
    const thinnest = Math.min(...sizes.map((size, i) => size / (0.35 + (i % 24) * 0.16)))
    const typical = mean(sizes.map((size, i) => size / (0.35 + (i % 24) * 0.16)))
    expect(thinnest).toBeLessThan(typical * 0.5)
    expect(Math.min(...sizes)).toBeGreaterThan(0)
  })
})

describe('roughness', () => {
  // The properties that make the series read as a market rather than as a
  // curve. They are statistical, so each is asserted over a long stretch — a
  // single instant can legitimately be quiet.

  const HOUR_MS = 3_600_000

  /** Absolute log-return per minute over `hours`, from the given start. */
  const returns = (symbol: Symbol, from: number, hours: number): number[] =>
    Array.from({ length: hours * 60 }, (_, i) => {
      const a = priceAt(symbol, from + i * 60_000)
      const b = priceAt(symbol, from + (i + 1) * 60_000)
      return Math.abs(Math.log(b / a))
    })

  it('clusters its volatility — quiet stretches and violent ones', () => {
    // Bucket a week of minute returns by hour and compare the calmest hour to
    // the busiest. A constant-amplitude path lands near 1; a market does not.
    const week = returns(asSymbol('BTC'), NOW, 24 * 7)
    const perHour = Array.from({ length: 24 * 7 }, (_, h) => {
      const slice = week.slice(h * 60, (h + 1) * 60)
      return slice.reduce((a, b) => a + b, 0) / slice.length
    }).sort((a, b) => a - b)

    const calm = perHour[Math.floor(perHour.length * 0.1)]!
    const busy = perHour[Math.floor(perHour.length * 0.9)]!
    // 3.5, against a measured 4.1. The threshold is deliberately below the
    // measured value rather than at it: the envelope is a three-way trade
    // between this ratio, second-to-second continuity, and how dead the calm
    // stretches get (see `volRegime`), so the next person to move one of those
    // dials should get a failure that means "you broke clustering", not one that
    // means "you moved it by 2%". A constant-amplitude path scores about 1.2.
    expect(busy / calm).toBeGreaterThan(3.5)
  })

  it('does not repeat itself', () => {
    // The deepest tell, and the last one fixed. The path used to be a sum of
    // sines with 24h, 168h and 720h periods, which means it drew the SAME shape
    // every day and again every week — scroll out far enough and the silhouette
    // recurs on a metronome. No market does that.
    //
    // Autocorrelation of hourly log-returns at exactly those three lags is the
    // direct measurement: a periodic path spikes at its own period, and this one
    // should be indistinguishable from zero there.
    const n = 24 * 400
    const returns = Array.from({ length: n }, (_, i) =>
      Math.log(priceAt(asSymbol('BTC'), NOW + (i + 1) * 3_600_000) / priceAt(asSymbol('BTC'), NOW + i * 3_600_000)),
    )
    const mean = returns.reduce((a, b) => a + b, 0) / n
    const dev = returns.map((x) => x - mean)
    const variance = dev.reduce((a, b) => a + b * b, 0)

    for (const lag of [24, 168, 720]) {
      let sum = 0
      for (let i = 0; i + lag < n; i++) sum += dev[i]! * dev[i + lag]!
      // The sine version scored an order of magnitude above this at its periods.
      expect(Math.abs(sum / variance)).toBeLessThan(0.1)
    }
  })

  it('never goes dead, only quiet', () => {
    // This test exists because the first version of the envelope failed it, and
    // nothing else in the suite noticed: every assertion above passed while the
    // calm end of the regime flattened 15m bars into a row of dashes with no
    // bodies and no wicks, for a day at a stretch. It took looking at a render
    // to catch. A quiet market still trades, so the QUIETEST bar is the thing
    // worth pinning — an average would have hidden it too.
    //
    // A YEAR, not the fortnight this first scanned. The fortnight was not a
    // considered window, it was the one that happened to be measured, and it
    // made the test a liar in the most embarrassing way available to a minimum:
    // it passed at > 0.1% only because a short scan misses the counterexamples.
    // The quietest aligned bar is 0.106% over a fortnight, 0.095% over 90 days
    // and 0.055% over a year. Scan long enough to see the tail, then set the
    // bound below it — a minimum asserted over a window chosen after the fact
    // is just the measurement wearing an assertion's clothes.
    //
    // 0.03% of an 80k BTC is a $24 bar: small, still a bar. Dead was zero.
    const span = TIMEFRAME_MS['15m']
    const start = barOpenTime('15m', NOW)
    let flattest = Infinity

    for (let i = 0; i < 24 * 365 * 4; i++) {
      const bar = candleAt(asSymbol('BTC'), '15m', start + i * span, start + (i + 1) * span)
      flattest = Math.min(flattest, (bar.high - bar.low) / bar.low)
    }

    expect(flattest).toBeGreaterThan(0.0003)
  })

  it('prints impulses — moves far outside the typical minute', () => {
    const month = returns(asSymbol('ETH'), NOW, 24 * 30)
    const sorted = [...month].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]!
    // A fat tail, which is what leaves a long wick on a chart. A smooth sum of
    // sines cannot do this: its largest minute is a small multiple of its
    // median one.
    expect(Math.max(...month) / median).toBeGreaterThan(20)
  })

  it('stays continuous through an impulse', () => {
    // The roughness must not buy itself a tear. Every second of a month, the
    // path moves less than a tenth of a percent — the invariant the chart's
    // incremental last-bar update depends on.
    for (let i = 0; i < 24 * 30 * 60; i++) {
      const at = NOW + i * 60_000
      const step = Math.abs(priceAt(asSymbol('SOL'), at + 1000) / priceAt(asSymbol('SOL'), at) - 1)
      expect(step).toBeLessThan(0.001)
    }
  })

  it('gives a bar two wicks of different lengths', () => {
    // Symmetric fuzz produces bars whose upper and lower wicks match. Over a
    // day of 15m bars, the ratio should vary a lot.
    const span = TIMEFRAME_MS['15m']
    const start = barOpenTime('15m', NOW) - 96 * span
    const ratios = Array.from({ length: 96 }, (_, i) => {
      const bar = candleAt(asSymbol('BTC'), '15m', start + i * span, NOW + 24 * HOUR_MS)
      const body = Math.max(bar.open, bar.close)
      const upper = bar.high - body
      const lower = Math.min(bar.open, bar.close) - bar.low
      return lower === 0 ? Infinity : upper / lower
    }).filter((r) => Number.isFinite(r))

    expect(ratios.length).toBeGreaterThan(50)
    expect(Math.max(...ratios) / Math.min(...ratios)).toBeGreaterThan(10)
  })
})
