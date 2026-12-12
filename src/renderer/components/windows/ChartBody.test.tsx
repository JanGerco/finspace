// How the chart decides between redrawing and ticking.
//
// This is not a rendering test — the charting library is stubbed under vitest
// (see src/renderer/test/lightweight-charts.stub.ts). It pins the decision the
// component makes about the data it is handed, which is where the bug actually
// lives: a candle feed opens with the LIVE bar and the backfill lands a moment
// later, so the first array a chart sees is one bar and the second is five
// hundred — same symbol, same timeframe. Treating that second array as a tick
// leaves the desk showing one enormous candle, which is exactly what the first
// version of this component did.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, render } from '@testing-library/react'
import type { Candle } from '@shared/models/market'
import type { FeedState } from '@shared/models/feed'
import { resetMarketStore } from '@/stores/marketStore'
import { resetStubCharts, stubCharts, stubSeries } from '@/test/lightweight-charts.stub'
import { ChartBody } from './ChartBody'
import { asSymbol } from '@shared/primitives'

const SPAN = 900_000 // 15m
const START = Date.UTC(2026, 5, 15, 0, 0, 0)

let push: (state: FeedState) => void = () => undefined

function bars(count: number, from = START): Candle[] {
  return Array.from({ length: count }, (_, i) => ({
    time: from + i * SPAN,
    open: 100 + i,
    high: 101 + i,
    low: 99 + i,
    close: 100.5 + i,
    volume: 10 + i,
  }))
}

function pushCandles(candles: Candle[]): void {
  act(() => {
    push({
      id: 'candles:BTC:15m',
      key: { kind: 'candles', symbol: asSymbol('BTC'), timeframe: '15m' },
      kind: 'candles',
      status: 'live',
      data: candles,
      error: null,
      ts: 1,
    })
  })
}

/** The price series is the first one the component creates. */
const price = (): (typeof stubSeries)[number] => stubSeries[0]!

beforeEach(() => {
  resetMarketStore()
  resetStubCharts()
  ;(window as unknown as { api: unknown }).api = {
    market: {
      source: () => new Promise<'fixture'>(() => undefined),
      subscribe: () => Promise.resolve(null),
      unsubscribe: () => Promise.resolve(null),
      retry: () => Promise.resolve(null),
      fetch: () => Promise.resolve({ kind: 'symbols', symbols: [] }),
      onUpdate: (listener: (state: FeedState) => void) => {
        push = listener
        return () => undefined
      },
    },
  }
})

afterEach(() => {
  act(() => resetMarketStore())
  delete (window as unknown as { api?: unknown }).api
})

describe('ChartBody', () => {
  it('draws a backfill that arrives after the live bar', () => {
    render(<ChartBody symbol={asSymbol('BTC')} timeframe="15m" />)

    // The live bar first — one bar, on its own.
    pushCandles(bars(1, START + 199 * SPAN))
    expect(price().data).toHaveLength(1)

    // Then the backfill, which starts earlier and is far longer.
    pushCandles(bars(200))
    expect(price().data).toHaveLength(200)
    expect(price().setDataCalls).toBe(2)
  })

  it('frames the whole backfill, not the live bar it opened on', () => {
    render(<ChartBody symbol={asSymbol('BTC')} timeframe="15m" />)

    // The live bar alone frames a span of a few dollars.
    pushCandles(bars(1, START + 199 * SPAN))
    const framed = stubCharts[0]!.fitCalls

    // The history that lands a moment later has to be framed again, or the
    // desk is left reading five hundred bars through a one-bar price scale.
    pushCandles(bars(200))
    expect(stubCharts[0]!.fitCalls).toBe(framed + 1)
  })

  it('holds the viewport when the feed drops bars off the front', () => {
    render(<ChartBody symbol={asSymbol('BTC')} timeframe="15m" />)
    pushCandles(bars(200))
    const framed = stubCharts[0]!.fitCalls

    // Same series, history rolled FORWARD — someone may be reading it, so the
    // redraw must not re-frame.
    pushCandles(bars(200, START + 50 * SPAN))
    expect(price().setDataCalls).toBe(2)
    expect(stubCharts[0]!.fitCalls).toBe(framed)
  })

  it('ticks the open bar in place rather than redrawing', () => {
    render(<ChartBody symbol={asSymbol('BTC')} timeframe="15m" />)
    pushCandles(bars(200))
    const redraws = price().setDataCalls

    // The same series with the last bar moved — what a live feed sends once a
    // second. Redrawing here would throw away the user's scroll position.
    const ticked = bars(200)
    ticked[199] = { ...ticked[199]!, close: 999 }
    pushCandles(ticked)

    expect(price().setDataCalls).toBe(redraws)
    expect(price().updateCalls).toBe(1)
    expect(price().data).toHaveLength(200)
  })

  it('appends a new bar without redrawing', () => {
    render(<ChartBody symbol={asSymbol('BTC')} timeframe="15m" />)
    pushCandles(bars(200))
    const redraws = price().setDataCalls

    pushCandles(bars(201))
    expect(price().setDataCalls).toBe(redraws)
    expect(price().data).toHaveLength(201)
  })

  it('redraws when the series is replaced under it', () => {
    render(<ChartBody symbol={asSymbol('BTC')} timeframe="15m" />)
    pushCandles(bars(200))
    const redraws = price().setDataCalls

    // A window scrolled back in time: same key, different history.
    pushCandles(bars(200, START - 500 * SPAN))
    expect(price().setDataCalls).toBe(redraws + 1)
  })

  it('keeps a volume bar for every candle', () => {
    render(<ChartBody symbol={asSymbol('BTC')} timeframe="15m" />)
    pushCandles(bars(200))
    const volume = stubSeries[1]!
    expect(volume.data).toHaveLength(200)
  })
})
