// A stand-in for Hyperliquid's `info` endpoint that reproduces the VENUE'S
// RULES rather than replaying one recorded response.
//
// Why this exists at all: the recorded fixtures in
// `hyperliquid/__fixtures__/` are a fixed 24-bar array, so no test built on
// them can express "the venue returned one bar more than we asked for". That is
// exactly the bug that shipped — `getCandles` handed back `limit + 1` bars
// live while `FixtureMarketDataProvider` honoured `limit` exactly — and it was
// invisible offline because the only offline candle response was a constant.
//
// So this module encodes the two live behaviours the recordings cannot:
//
//   1. `candleSnapshot` returns every bar whose open falls in
//      `[startTime, endTime]` INCLUSIVE, snapping `startTime` down to the bar
//      that contains it. A window sized as N bar-widths therefore holds N + 1
//      bars.
//   2. `l2Book.time` is the exchange's clock, which can — and, measured live,
//      does — sit slightly AHEAD of ours.
//
// It lives outside any `.test.ts` file because two suites need it: the
// Hyperliquid regression tests and the cross-provider contract suite. Both
// stay fully offline; nothing here touches the network.

import type { Millis, Timeframe } from '@shared/primitives'
import { TIMEFRAME_MS } from '@shared/models/market'
import { HyperliquidRestClient } from '../hyperliquid/client'

/** One bar on the wire. Hyperliquid sends every number as a decimal string, so
 *  the stub does too — a stub that sent JSON numbers would quietly stop
 *  exercising `numeric` in `schemas.ts`. */
interface WireCandle {
  t: number
  T: number
  s: string
  i: string
  o: string
  c: string
  h: string
  l: string
  v: string
  n: number
}

interface CandleSnapshotReq {
  coin: string
  interval: string
  startTime: number
  endTime: number
}

/** The venue's `[startTime, endTime]` inclusive rule, in full. `startTime` is
 *  snapped DOWN to the bar containing it, which is the half of the rule that
 *  produces the surplus bar. */
export function inclusiveCandleWindow(req: CandleSnapshotReq): WireCandle[] {
  const span = TIMEFRAME_MS[req.interval as Timeframe]
  const first = Math.floor(req.startTime / span) * span
  const bars: WireCandle[] = []
  for (let t = first; t <= req.endTime; t += span) {
    // Prices walk upward by one unit per bar. Nothing here depends on the
    // values — only on which bars came back, and in what order — but a
    // constant price would let a broken sort pass.
    const open = 10_000 + (t - first) / span
    bars.push({
      t,
      T: t + span - 1,
      s: req.coin,
      i: req.interval,
      o: String(open),
      c: String(open + 0.5),
      h: String(open + 1),
      l: String(open - 1),
      v: '1.5',
      n: 10,
    })
  }
  return bars
}

export interface VenueStubOptions {
  /** The provider's clock. `l2Book.time` is reported relative to it. */
  now: Millis
  /** How far ahead of `now` the venue stamps its book. Live Hyperliquid was
   *  measured 0.8s in the future, so that is the default: a stub that agreed
   *  with our clock would not test the clamp. */
  bookSkewMs?: number
}

/** A `HyperliquidRestClient` wired to the rules above instead of to a socket. */
export function stubVenueRest(options: VenueStubOptions): HyperliquidRestClient {
  const skew = options.bookSkewMs ?? 800
  const fetchImpl = async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    const json = (): unknown => {
      switch (body.type) {
        case 'candleSnapshot':
          return inclusiveCandleWindow(body.req as CandleSnapshotReq)
        case 'l2Book':
          return {
            coin: String(body.coin),
            time: options.now + skew,
            // A deliberately awkward spread: 0.9 on a ~76.7k mid is
            // 0.1173...bps, so a provider that forgets to round is caught by
            // the digits rather than by luck.
            levels: [
              [
                { px: '76702.0', sz: '1.5', n: 3 },
                { px: '76701.0', sz: '2.0', n: 4 },
              ],
              [
                { px: '76702.9', sz: '1.1', n: 2 },
                { px: '76703.9', sz: '3.0', n: 5 },
              ],
            ],
          }
        default:
          return null
      }
    }
    return { ok: true, status: 200, json: async () => json() } as Response
  }
  return new HyperliquidRestClient({ fetchImpl: fetchImpl as unknown as typeof fetch })
}
