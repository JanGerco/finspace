// Deterministic synthetic market data.
//
// Every value FinSpace can show is a pure function of (symbol, timestamp). That
// is the whole design, and it buys three things at once:
//
//   * the desk LOOKS alive — the price path keeps moving because `now` keeps
//     moving, with no stored state anywhere,
//   * it is reproducible — the same instant always produces the same price, so
//     a screenshot can be reasoned about and a test can assert on it,
//   * every surface agrees — the chart's last close, the market-stats price,
//     the order-book mid and a position's mark price all come from `priceAt`,
//     so the desk is never internally contradictory the way three independent
//     random walks would be.
//
// Nothing here is a market model. It is a plausible-looking curve, and the only
// promise it makes is that it is self-consistent.

import { asSymbol, type Millis, type Symbol, type Timeframe } from '@shared/primitives'
import { ProviderError } from '../types'
import { TIMEFRAME_MS } from '@shared/models/market'

/**
 * Where each series sits. Round numbers on purpose — a fixture that reads as a
 * real quote invites someone to act on it.
 *
 * Round, but not arbitrary: the anchors track a real era, because the OTHER way
 * to give a fixture away is to be out of date. A trader who knows where BTC is
 * reads 112k in an 80k market and stops trusting the desk before they have
 * looked at a single window — the level is the one number on screen they can
 * check without checking anything. Hyperliquid's mids on 2026-08-24 were BTC
 * $78,923, ETH $2,474, SOL $96.52, so the three below sit 1.4% / 1.1% / 3.6%
 * above spot: the roundest number within a few percent, in each case, rather
 * than the nearest one. SOL is the loose fit and stays 100 on purpose — a
 * three-digit price has no round option closer, and "conspicuously synthetic"
 * is worth more here than a fourth percent of accuracy.
 *
 * Which means these ROT. They were 112k/4.2k/205 for the era before this one,
 * and the next person to notice the desk quoting a market that no longer exists
 * should refresh them here, re-measure the numbers cited in `TREND_AMPLITUDE`,
 * rescale `DEMO_BOOK` in `provider.ts` (a book anchored to the old level shows
 * every position as a catastrophe), and re-run `npm run fixtures:capture`.
 * Nothing else is coupled to the level: everything the captured tests assert on
 * — 24h change, funding, premium — is a RATIO, so it survives a rescale
 * untouched.
 */
/**
 * The markets this venue has parameters for.
 *
 * The fixture venue's universe, and the honest one: every table below is
 * hand-tuned per asset, so a fourth market is three constants and a judgement
 * about how it should feel, not a row of defaults. `listSymbols()` returns
 * exactly this — which is now a real answer to a real question
 * rather than a filter over a constant that could only ever return these three.
 *
 * Kept as a literal tuple beside the branded list so the tables can stay
 * exhaustive `Record`s: a fourth name here is a compile error in each of them,
 * which is the property the closed `Symbol` union used to give the whole app.
 */
export const FIXTURE_SYMBOL_NAMES = ['BTC', 'ETH', 'SOL'] as const
type FixtureSymbol = (typeof FIXTURE_SYMBOL_NAMES)[number]

export const FIXTURE_SYMBOLS: readonly Symbol[] = FIXTURE_SYMBOL_NAMES.map(asSymbol)

export function isFixtureSymbol(symbol: string): symbol is FixtureSymbol {
  return (FIXTURE_SYMBOL_NAMES as readonly string[]).includes(symbol)
}

/**
 * Narrow a symbol to one this venue has numbers for, or refuse.
 *
 * The refusal is the same shape Hyperliquid gives for an unlisted coin, and it
 * matters more here than it looks: without it, `ANCHOR[symbol]` for an unknown
 * market is `undefined`, and every price derived from it is `NaN` — a chart of
 * nothing, silently, which is the failure mode this repo exists to avoid.
 */
function params(symbol: Symbol): FixtureSymbol {
  if (!isFixtureSymbol(symbol)) {
    throw new ProviderError('not-found', `${symbol} is not listed on the fixture venue`)
  }
  return symbol
}

const ANCHOR: Record<FixtureSymbol, number> = {
  BTC: 80_000,
  ETH: 2_500,
  SOL: 100,
}

/** Per-symbol volatility multiplier, applied to every wave amplitude below.
 *  SOL swings roughly twice as hard as BTC, which is what makes three windows
 *  side by side read as three different assets rather than one scaled curve. */
const VOL: Record<FixtureSymbol, number> = { BTC: 1, ETH: 1.35, SOL: 1.9 }

/** Quote decimals. Drives price formatting AND the order-book tick, so a BTC
 *  book steps in dollars while SOL steps in tenths of a cent. */
export const PRICE_DECIMALS: Record<FixtureSymbol, number> = { BTC: 1, ETH: 2, SOL: 3 }

/** Rough 24h USD volume per symbol, before the intraday shape is applied. */
const DAY_VOLUME_USD: Record<FixtureSymbol, number> = {
  BTC: 1.9e9,
  ETH: 8.4e8,
  SOL: 3.1e8,
}

/** Open interest in base units, before the slow drift. */
const OPEN_INTEREST_BASE: Record<FixtureSymbol, number> = { BTC: 24_800, ETH: 410_000, SOL: 6_900_000 }

/** Typical size at the touch, in base units — the order book's scale. */
const BOOK_UNIT: Record<FixtureSymbol, number> = { BTC: 3.2, ETH: 62, SOL: 1_450 }

const HOUR = 3_600_000
const DAY = 86_400_000

/* ----------------------------------------------------------------- noise */

/** 32-bit integer hash. Cheap, well-mixed enough for texture, and — unlike
 *  Math.random — a pure function, which is the only property we need. */
function hash(...parts: number[]): number {
  let h = 0x811c9dc5
  for (const part of parts) {
    let x = Math.imul(Math.trunc(part) | 0, 0x9e3779b1) >>> 0
    x ^= x >>> 15
    h = Math.imul(h ^ x, 0x01000193) >>> 0
  }
  h ^= h >>> 13
  return h >>> 0
}

/** Hash mapped to [0,1). */
function unit(...parts: number[]): number {
  return hash(...parts) / 0x1_0000_0000
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t)
}

/**
 * Value noise in [-1,1]: interpolate between per-integer hashes with a smooth
 * curve. White noise would give the price path a fuzz no chart ever shows;
 * this gives it wiggle, which is what a real series looks like at any zoom.
 */
function valueNoise(seed: number, x: number): number {
  const i = Math.floor(x)
  const t = smoothstep(x - i)
  const a = unit(seed, i) * 2 - 1
  const b = unit(seed, i + 1) * 2 - 1
  return a + (b - a) * t
}

/**
 * Fractional Brownian motion: value noise summed over octaves, each half the
 * amplitude and 2.17× the frequency of the one before it.
 *
 * This is the answer to the last thing that gave the old path away. A sum of
 * sines is EXACTLY PERIODIC — the 24h term drew the same shape every day and
 * the weekly term drew it again every week, so scrolling out showed the same
 * silhouette recurring on a metronome. No market does that, and no amount of
 * added noise hides it; it is the tell that survives everything else.
 *
 * fBm buys both things the sines were there for and drops the repetition. It is
 * BOUNDED — the octaves are normalized, so the result is in [-1,1] and the
 * price band stays a hard guarantee rather than a hope — and it has structure at
 * every scale, which is what a trend actually is.
 *
 * The lacunarity is 2.17 and not 2 on purpose. At exactly 2, every octave's
 * lattice points land on top of the coarsest octave's, and value noise has zero
 * derivative at a lattice point, so the sum inherits a flat spot on a regular
 * grid — periodicity walking back in through the door we just closed. An
 * off-integer ratio means the octaves never agree on where their joints are.
 */
function fbm(seed: number, x: number, octaves: number): number {
  let sum = 0
  let norm = 0
  let amplitude = 1
  let frequency = 1
  for (let i = 0; i < octaves; i++) {
    sum += amplitude * valueNoise(seed + i * 17, x * frequency)
    norm += amplitude
    amplitude *= 0.5
    frequency *= 2.17
  }
  return sum / norm
}

function symbolSeed(symbol: Symbol): number {
  return symbol === 'BTC' ? 11 : symbol === 'ETH' ? 23 : 37
}

/* ------------------------------------------------------------- roughness */

/**
 * The volatility envelope.
 *
 * A market's defining texture is not that it is noisy but that its noise
 * ARRIVES IN CLUSTERS — quiet hours where a chart barely breathes, then a
 * stretch where every bar is a fight. Constant amplitude is the single thing
 * that gives a synthetic series away at a glance, because no real market is
 * equally busy at 04:00 and at the open.
 *
 * Two octaves, exponentiated so the result is multiplicative and never
 * negative, then floored: roughly [0.65, 7.2], turning over across a day and
 * across a session. Applied to the SHORT terms only — the long waves are what
 * keep the series inside the band its anchor promises, and a regime that scaled
 * them too would turn a quiet week into a flat line.
 *
 * Three numbers here were measured rather than chosen, and all three are
 * trade-offs against each other:
 *
 *   * The weighting is lopsided (0.82/0.18) because averaging octaves NARROWS
 *     the distribution. Two equal noises cancel each other's extremes, so an
 *     even split spends amplitude without buying regime — it cost about a third
 *     of the calm-to-busy ratio at the same multiplier. One dominant slow
 *     octave, with the second present only so the envelope does not itself read
 *     as a sine, is what actually produces stretches.
 *   * The multiplier (1.9) is capped by continuity, not by taste. The fast
 *     grain it scales has to hold together second-to-second (see `impulse`);
 *     here the worst second in three days moves 6.8e-4 against a ceiling of
 *     1e-3. 2.1 bought a slightly better ratio and left only a quarter of that
 *     margin, which is not a trade worth making for texture.
 *   * The floor (see below) costs ratio directly — it lifts both ends, so it
 *     cost about a third of the ratio and the multiplier was raised to pay it
 *     back. It is still right, because the alternative is worse than a narrow
 *     ratio.
 *
 * As it stands: a calm hour and a busy one differ by 3.98×, and the quietest 15m
 * bar in a YEAR still has a range of 0.055% — about $44 on an 80k BTC. The
 * 0.16%-in-a-fortnight this line used to claim was wrong twice over: measured on
 * windows offset from the 15m grid, and over a span short enough to miss the
 * quiet tail entirely. Both numbers here are scale-invariant, so re-anchoring
 * does not move them; changing the envelope does.
 */
function volRegime(seed: number, hours: number): number {
  const slow = valueNoise(seed + 41, hours / 30)
  const quick = valueNoise(seed + 43, hours / 7)
  // Floored, and the floor is not a safety rail — it is the correction to the
  // first version of this function. A raw exponential bottoms out near 0.2,
  // which does not make the desk calm, it makes it DEAD: 15m bars collapse to a
  // row of dashes with no bodies and no wicks, for a day at a stretch. A quiet
  // market still trades. Reading a flat line as "quiet" is a mistake only
  // someone who has never watched one would make.
  return REGIME_FLOOR + Math.exp((0.82 * slow + 0.18 * quick) * 1.9)
}

/**
 * Negative skew, for the fastest grain.
 *
 * Crypto falls faster than it rises: down moves are impulsive, up moves grind.
 * Squaring biases large excursions downward whatever their sign, and
 * subtracting the mean of x² over [-1,1] stops the term adding a drift of its
 * own. This is the reason a bar's two wicks come out different lengths, which
 * symmetric fuzz can never manage.
 */
function skew(x: number): number {
  return x - 0.45 * (x * x - 1 / 3)
}

/** The quietest the envelope gets. See `volRegime`. */
const REGIME_FLOOR = 0.5

/**
 * How far the trend can carry the price from its anchor, in log terms.
 *
 * The hard ceiling: `fbm` is normalized to [-1,1], so the trend can never carry
 * BTC outside exp(±0.45) of its anchor — 51k to 125k at 80k — whatever else the
 * path does. The reason it can be this generous is that fBm almost never
 * reaches its bound (that needs every octave to align at once), so the LIVED
 * range is a fraction of it. Measured hourly over the year following the test
 * suite's fixed instant: about 54k to 107k. That is a market that has gone
 * somewhere, inside a band the anchor can still promise.
 *
 * The dollars are the anchor's, not this constant's, so they move when `ANCHOR`
 * does; the ratios (x0.64 to x1.57 bounding a lived x0.67 to x1.34) are what
 * this number actually fixes.
 *
 * This is the trade the sines could not make. Their bound was reached often, so
 * the amplitude had to stay small to keep the band — which is exactly why the
 * old path looked like a ripple rather than a market.
 */
const TREND_AMPLITUDE = 0.45

/**
 * Hours between impulse draws, and the fraction of draws that fire.
 *
 * Tuned down from one-a-day at up to 3.5%, which looked right in the numbers and
 * wrong on the screen: against a calm 50-hour stretch — where the whole 15m
 * panel spans about 5% — a 3.5% spike is a vertical cliff two-thirds the height
 * of the chart, and two of them inside two days reads as a broken feed rather
 * than as a violent market. An impulse has to be an EVENT, which means both
 * smaller than the range it interrupts and rarer than the range's own swings.
 */
const IMPULSE_BUCKET_H = 6
const IMPULSE_ODDS = 0.18
/** How long an impulse takes to arrive, in hours. Fast enough to print a
 *  near-vertical 1m bar; slow enough that the path stays CONTINUOUS, which is
 *  not a stylistic choice — a chart that receives its last bar incrementally
 *  would otherwise show a tear no venue ever sends. */
const IMPULSE_RISE_H = 150 / 3600

/**
 * Impulses — the spike-and-retrace a sum of sines can never do.
 *
 * Every sixth hour draws for one: a fast move, resolving over a couple of
 * minutes, decaying back over the next hour or two. Mean-reverting rather than
 * a permanent step, for two reasons. A step would random-walk the price out of
 * its anchor's band over a year. And the retrace is the interesting half
 * anyway — it is what leaves a long wick behind, and it is what a cascade of
 * liquidations actually looks like once it is over.
 *
 * Down-spikes are drawn more often than up, which is the asymmetry a perp
 * market has. Deliberately NOT scaled by the volatility regime: an impulse is
 * an event with its own size, and letting a busy regime multiply it too is how
 * the path would end up tearing between one second and the next.
 */
function impulse(seed: number, hours: number): number {
  let total = 0
  // A bucket's impulse is still decaying into the next one, so the recent few
  // are summed; anything older has decayed below a tick.
  for (let back = 2; back >= 0; back--) {
    const bucket = Math.floor(hours / IMPULSE_BUCKET_H) - back
    if (unit(seed + 61, bucket) > IMPULSE_ODDS) continue

    const firedAt = (bucket + unit(seed + 62, bucket)) * IMPULSE_BUCKET_H
    const age = hours - firedAt
    if (age < 0) continue

    const magnitude = 0.004 + unit(seed + 63, bucket) * 0.014
    const direction = unit(seed + 64, bucket) < 0.42 ? 1 : -1
    total +=
      direction * magnitude * smoothstep(Math.min(1, age / IMPULSE_RISE_H)) * Math.exp(-age / 1.2)
  }
  return total
}

/* ----------------------------------------------------------------- price */

/**
 * The price path, in hours-since-epoch.
 *
 * Waves over three long timescales — month, week, day — carry the trend and
 * fix the band. Everything faster is scaled by the volatility regime, so the
 * same chart is placid in one stretch and violent in another: two session
 * waves, two octaves of grain, and then the impulse term on top.
 *
 * Every timeframe reads the SAME function, so a 1h bar still contains exactly
 * the four 15m bars that make it up. That invariant is precisely why the
 * roughness lives HERE, in the path, and not in `candleAt` — a wick invented
 * per-bar would make a 15m window and a 1h window disagree about the same
 * minute, which is the one thing this module promises never happens.
 */
function logDrift(symbol: Symbol, hours: number): number {
  const seed = symbolSeed(symbol)
  const regime = volRegime(seed, hours)

  // The trend: five octaves from a month down to about a day and a half. NOT
  // scaled by the regime — this is the term that fixes the band, and a quiet
  // week that flattened the trend too would be a week with no market in it.
  const trend = TREND_AMPLITUDE * fbm(seed + 71, hours / 720, 5)

  // What the intraday chart lives on: four octaves from a session down to about
  // half an hour, then the minute grain, skewed. Both scaled by the regime, so
  // this is the part that goes quiet and violent.
  const session = 0.042 * fbm(seed + 91, hours / 6, 4)
  const grain = 0.0026 * skew(valueNoise(seed + 1, hours * 30))

  return (trend + regime * (session + grain) + impulse(seed, hours)) * VOL[params(symbol)]
}

/** Price of `symbol` at an instant. The single source every other value in
 *  this module — and every window on screen — is derived from. */
export function priceAt(symbol: Symbol, ts: Millis): number {
  return ANCHOR[params(symbol)] * Math.exp(logDrift(symbol, ts / HOUR))
}

export function roundPrice(symbol: Symbol, price: number): number {
  const factor = 10 ** PRICE_DECIMALS[params(symbol)]
  return Math.round(price * factor) / factor
}

/* --------------------------------------------------------------- candles */

/** Sub-samples per bar. High and low are the extremes over these, so too few
 *  makes every wick the same length — and now that the path can move most of
 *  its range in two minutes, too few also MISSES a spike outright, which is how
 *  a 1h bar would come to contradict the 15m bars inside it. 60 keeps a 1h
 *  bar's sampling grid at one minute, below the impulse rise. */
const SAMPLES_PER_BAR = 60

export function barOpenTime(timeframe: Timeframe, ts: Millis): Millis {
  const span = TIMEFRAME_MS[timeframe]
  return Math.floor(ts / span) * span
}

export interface FixtureCandle {
  time: Millis
  open: number
  high: number
  low: number
  close: number
  volume: number
}

/**
 * One bar. `now` truncates the sampling window, so the CURRENT bar is a partial
 * bar that grows as the clock moves — its close ticks and its high/low only
 * ever widen, exactly like a live bar from a venue.
 */
export function candleAt(
  symbol: Symbol,
  timeframe: Timeframe,
  openTime: Millis,
  now: Millis,
): FixtureCandle {
  const span = TIMEFRAME_MS[timeframe]
  const end = Math.min(openTime + span, Math.max(now, openTime + 1))

  const open = priceAt(symbol, openTime)
  let high = open
  let low = open
  let close = open

  for (let i = 1; i <= SAMPLES_PER_BAR; i++) {
    const ts = openTime + ((end - openTime) * i) / SAMPLES_PER_BAR
    const price = priceAt(symbol, ts)
    if (price > high) high = price
    if (price < low) low = price
    close = price
  }

  // Volume tracks the bar's range — quiet bars are small, violent bars big —
  // with a hash-driven wobble so the histogram is not a smooth envelope.
  const range = Math.abs(high - low) / open
  const share = span / DAY
  const wobble = 0.6 + unit(symbolSeed(symbol), openTime / span) * 0.9
  const usd = DAY_VOLUME_USD[params(symbol)] * share * wobble * (0.55 + range * 45)

  return {
    time: openTime,
    open: roundPrice(symbol, open),
    high: roundPrice(symbol, high),
    low: roundPrice(symbol, low),
    close: roundPrice(symbol, close),
    volume: Math.round((usd / close) * 1000) / 1000,
  }
}

/** `limit` bars ending with the one in progress at `now`, oldest first. */
export function candleSeries(
  symbol: Symbol,
  timeframe: Timeframe,
  limit: number,
  now: Millis,
  endTime?: Millis,
): FixtureCandle[] {
  const span = TIMEFRAME_MS[timeframe]
  const last = barOpenTime(timeframe, endTime ?? now)
  const bars: FixtureCandle[] = []
  for (let i = limit - 1; i >= 0; i--) {
    bars.push(candleAt(symbol, timeframe, last - i * span, now))
  }
  return bars
}

/* --------------------------------------------------------------- funding */

/**
 * Funding follows recent momentum, which is roughly what it does on a real
 * venue: a market that has run up pays longs' funding to shorts.
 *
 * The scaling is the part that matters. Hyperliquid's BTC funding sits near
 * 0.00125%/h — about 11% annualized — and only reaches 0.01%/h in a hot market.
 * An unscaled momentum term produces three-digit APRs on an ordinary day, which
 * a trader reads as broken before they read it as fake. So momentum is divided
 * down to that range and clamped at 0.02%/h (~175% APR) for the violent case.
 */
export function fundingRateAt(symbol: Symbol, ts: Millis): number {
  const momentum = priceAt(symbol, ts) / priceAt(symbol, ts - 4 * HOUR) - 1
  const raw = momentum / 1_200 + valueNoise(symbolSeed(symbol) + 5, ts / HOUR / 3) * 0.000008
  // The floor is the venue's own baseline: funding is mildly positive by
  // default because perps trade at a premium more often than not.
  return Math.max(-0.0002, Math.min(0.0002, raw + 0.0000125))
}

/** Mark-vs-oracle premium implied by the funding rate, fractional. */
export function premiumAt(symbol: Symbol, ts: Millis): number {
  return (fundingRateAt(symbol, ts) - 0.0000125) * 8
}

export function openInterestAt(symbol: Symbol, ts: Millis): number {
  const drift = 1 + 0.09 * valueNoise(symbolSeed(symbol) + 9, ts / HOUR / 8)
  return OPEN_INTEREST_BASE[params(symbol)] * drift
}

/** 24h USD volume. Shaped rather than constant — a stats window whose volume
 *  never moves reads as a dead feed. */
export function volume24hUsdAt(symbol: Symbol, ts: Millis): number {
  const shape = 1 + 0.22 * valueNoise(symbolSeed(symbol) + 3, ts / HOUR / 5)
  const range = Math.abs(priceAt(symbol, ts) / priceAt(symbol, ts - 24 * HOUR) - 1)
  return DAY_VOLUME_USD[params(symbol)] * shape * (0.8 + range * 6)
}

/* ------------------------------------------------------------- orderbook */

/** One tick of the book's price grid. */
export function tickSize(symbol: Symbol): number {
  return 10 ** -PRICE_DECIMALS[params(symbol)] * (symbol === 'BTC' ? 10 : 1)
}

/** How ragged the ladder is: the share of levels that are near-empty, and the
 *  share that carry a wall. A book where every level is the mean of its
 *  neighbours is the order-book equivalent of a constant-amplitude chart. */
const BOOK_HOLE_ODDS = 0.12
const BOOK_WALL_ODDS = 0.94

/**
 * A level's resting size. Seeded on (symbol, side, level, ~second) so the
 * ladder re-shuffles about once a second — enough motion to read as live, slow
 * enough that the eye can still follow one level.
 *
 * The raggedness is the point. A real ladder has holes a market order falls
 * through and walls it stops against, and a window that never shows either has
 * never been tested against the case a trader actually cares about. Holes are
 * seeded on a ~4s bucket rather than the churn's ~1s, so a thin level stays
 * thin long enough to be READ rather than strobing.
 */
export function levelSize(symbol: Symbol, side: 'bid' | 'ask', level: number, ts: Millis): number {
  const seed = symbolSeed(symbol) + (side === 'bid' ? 100 : 200)
  const depth = 0.35 + level * 0.16 // the book thickens away from the touch
  const churn = 1 + valueNoise(seed + level, ts / 900)
  const grain = unit(seed + level, Math.floor(ts / 4000))
  const ragged = grain < BOOK_HOLE_ODDS ? 0.18 : grain > BOOK_WALL_ODDS ? 2.4 : 0.8 + grain * 0.5
  return Math.round(BOOK_UNIT[params(symbol)] * depth * churn * ragged * 1000) / 1000
}

/** Orders resting at a level. Null is a legitimate answer on some venues; this
 *  fixture publishes a count so the column is exercised. */
export function levelOrders(symbol: Symbol, side: 'bid' | 'ask', level: number, ts: Millis): number {
  const seed = symbolSeed(symbol) + (side === 'bid' ? 300 : 400)
  return 1 + Math.floor(unit(seed, level, Math.floor(ts / 1000)) * 24)
}

export { ANCHOR as FIXTURE_ANCHOR_PRICE, HOUR as FIXTURE_HOUR_MS }
