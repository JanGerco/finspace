// A stand-in for lightweight-charts under vitest.
//
// The real library draws to a canvas and reads colours through
// getComputedStyle. happy-dom provides neither a 2D context nor resolved custom
// properties, so mounting a real chart in a unit test throws before any
// assertion runs — and every test of the SHELL would then fail because one
// window inside it draws candles.
//
// Aliased in vitest.config.ts, so nothing in src/ knows this exists. The
// trade-off is explicit: chart RENDERING is not unit-testable here and belongs
// to a screenshot check against the running app. What these doubles preserve is
// the call sequence — a component that stops calling `setData`, or forgets to
// `remove()` the chart on unmount, still fails a test.

interface Bar {
  time: number
}

export interface StubSeries {
  setData: (data: Bar[]) => void
  update: (bar: Bar) => void
  priceScale: () => { applyOptions: (options: unknown) => void }
  /** What the component has pushed, for assertions. */
  data: Bar[]
  /** Counted separately so a test can tell a reload from a tick — which is the
   *  distinction the chart's whole update path turns on. */
  setDataCalls: number
  updateCalls: number
}

export interface StubChart {
  /** How many times the component asked for the whole series to be framed.
   *  A chart that loads data but never fits is the zoomed-in bug. */
  fitCalls: number
}

/** Every series created since the last `resetStubCharts()`, in creation order:
 *  price first, then volume, per chart. */
export const stubSeries: StubSeries[] = []

/** Every chart created since the last `resetStubCharts()`, in creation order. */
export const stubCharts: StubChart[] = []

export function resetStubCharts(): void {
  stubSeries.length = 0
  stubCharts.length = 0
}

function createSeries(): StubSeries {
  const series: StubSeries = {
    data: [],
    setDataCalls: 0,
    updateCalls: 0,
    setData(data) {
      series.setDataCalls += 1
      series.data = [...data]
    },
    update(bar) {
      series.updateCalls += 1
      // Replace-by-time, else append — the real library's contract, and the
      // reason a chart can be fed the same open bar once a second forever.
      const index = series.data.findIndex((existing) => existing.time === bar.time)
      if (index >= 0) series.data[index] = bar
      else series.data = [...series.data, bar]
    },
    priceScale: () => ({ applyOptions: () => undefined }),
  }
  stubSeries.push(series)
  return series
}

export function createChart(): {
  addSeries: () => StubSeries
  timeScale: () => { fitContent: () => void }
  resize: () => void
  applyOptions: () => void
  remove: () => void
} {
  const record: StubChart = { fitCalls: 0 }
  stubCharts.push(record)

  return {
    addSeries: () => createSeries(),
    timeScale: () => ({
      fitContent: () => {
        record.fitCalls += 1
      },
    }),
    resize: () => undefined,
    applyOptions: () => undefined,
    remove: () => undefined,
  }
}

/** Series definitions are opaque tokens to callers; identity is all that matters. */
export const CandlestickSeries = { type: 'Candlestick' } as const
export const HistogramSeries = { type: 'Histogram' } as const
export const LineSeries = { type: 'Line' } as const
