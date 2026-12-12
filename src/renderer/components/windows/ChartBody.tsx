// The chart — candles and volume, on lightweight-charts.
//
// Two things here are load-bearing:
//
//   * Colours are read from the CSS tokens at mount, not hard-coded. The candle
//     body is `--up` / `--down` (sage and brick), never pure green and red —
//     that pair is most of what makes a trading app look like this product
//     rather than a generic terminal, and a hex literal here would quietly
//     opt the largest coloured surface in the app out of the identity.
//   * The series is UPDATED, not re-set, while symbol and timeframe hold. A
//     `setData` on every tick throws away the user's scroll position, so the
//     chart would snap back to the right edge once a second while they were
//     looking at last Tuesday.

import { useEffect, useRef } from 'react'
import type { JSX } from 'react'
import {
  CandlestickSeries,
  HistogramSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts'
import type { Symbol, Timeframe } from '@shared/primitives'
import type { Candle } from '@shared/models/market'
import { useCandleFeed } from '@/hooks/useFeed'
import { retryFeed } from '@/stores/marketStore'
import { FeedFallback } from './FeedFallback'

/**
 * Resolve a token to a concrete colour the canvas can parse.
 *
 * Reading the custom property directly is not enough: `--up` is defined as
 * `var(--ok)`, and `getPropertyValue` hands back the unsubstituted `var(--ok)`.
 * Feeding that to the chart silently falls back to ITS defaults — which is how
 * a desk ends up drawing pure green and red candles while the stylesheet says
 * sage and brick.
 *
 * So the browser resolves it, on a throwaway element: whatever it computes is
 * by definition the same colour the DOM is painting.
 */
function token(el: HTMLElement, name: string, alpha = 1): string {
  const probe = document.createElement('span')
  probe.style.display = 'none'
  probe.style.color = alpha === 1 ? `rgb(var(${name}))` : `rgb(var(${name}) / ${alpha})`
  el.appendChild(probe)
  const resolved = getComputedStyle(probe).color
  probe.remove()

  // An invalid expression computes to the inherited colour rather than to
  // nothing, so the guard is on the shape: anything that is not an rgb()/rgba()
  // string means the token is missing (no stylesheet under a test renderer).
  return resolved.startsWith('rgb') ? resolved : '#888888'
}

export function ChartBody({
  symbol,
  timeframe,
}: {
  symbol: Symbol
  timeframe: Timeframe
}): JSX.Element {
  const feed = useCandleFeed(symbol, timeframe)
  const candles = feed?.data ?? null

  const hostRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const priceRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volumeRef = useRef<ISeriesApi<'Histogram'> | null>(null)
  /**
   * What the chart currently holds, so an incoming array can be classified.
   *
   * The key alone is not enough. A candle feed opens with the live bar and the
   * backfill lands a moment later, so the FIRST array a chart sees is often one
   * bar and the second is five hundred — same symbol, same timeframe. Keying
   * only on `symbol:timeframe` treats that as a tick and leaves the chart
   * showing a single enormous candle forever.
   */
  const loadedRef = useRef<{ key: string; firstTime: number; length: number } | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return

    const chart = createChart(host, {
      layout: {
        background: { color: 'transparent' },
        textColor: token(host, '--fg-faint'),
        fontFamily: "'IBM Plex Mono', ui-monospace, monospace",
        fontSize: 10,
        attributionLogo: false,
      },
      // Horizontal lines only: vertical gridlines add a second rhythm that
      // competes with the candles for the eye at this density.
      grid: {
        vertLines: { visible: false },
        horzLines: { color: token(host, '--border', 0.6) },
      },
      rightPriceScale: { borderColor: token(host, '--border') },
      timeScale: {
        borderColor: token(host, '--border'),
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        vertLine: { color: token(host, '--accent', 0.5), labelBackgroundColor: token(host, '--bg-elev') },
        horzLine: { color: token(host, '--accent', 0.5), labelBackgroundColor: token(host, '--bg-elev') },
      },
      autoSize: false,
    })

    const up = token(host, '--up')
    const down = token(host, '--down')

    const price = chart.addSeries(CandlestickSeries, {
      upColor: up,
      downColor: down,
      wickUpColor: up,
      wickDownColor: down,
      borderVisible: false,
    })

    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      // Its own overlay scale, pinned to the bottom fifth: volume shares the
      // pane but must never compete with price for vertical space.
      priceScaleId: '',
      color: token(host, '--fg-faint', 0.4),
    })
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } })

    chartRef.current = chart
    priceRef.current = price
    volumeRef.current = volume
    // A fresh chart holds nothing, so the next array is a load rather than a
    // tick — this matters on HMR, which re-runs this effect with a full series
    // already in the store.
    loadedRef.current = null

    // The window is resizable by hand and by the agent, so the chart follows
    // its container rather than the viewport.
    //
    // Deferred to the next frame on purpose: resizing the chart inside the
    // observer callback mutates layout during layout, which Chromium reports as
    // "ResizeObserver loop completed with undelivered notifications" — once per
    // frame, forever, into the log file main mirrors the renderer console into.
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const { clientWidth, clientHeight } = host
        if (clientWidth > 0 && clientHeight > 0) chart.resize(clientWidth, clientHeight)
      })
    })
    observer.observe(host)

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      chart.remove()
      chartRef.current = null
      priceRef.current = null
      volumeRef.current = null
    }
  }, [])

  useEffect(() => {
    const price = priceRef.current
    const volume = volumeRef.current
    const chart = chartRef.current
    if (price === null || volume === null || chart === null || candles === null || candles.length === 0) {
      return
    }

    const seriesKey = `${symbol}:${timeframe}`
    const last = candles[candles.length - 1]!
    const loaded = loadedRef.current

    const reload = (fit: boolean): void => {
      price.setData(candles.map(toBar))
      volume.setData(candles.map(toVolumeBar))
      if (fit) chart.timeScale().fitContent()
      loadedRef.current = { key: seriesKey, firstTime: candles[0]!.time, length: candles.length }
    }

    // A tick is the narrow case: same series, same history, at most one bar
    // longer than what is drawn. Everything else — a new symbol, a backfill, a
    // window scrolled off the front — is a reload.
    const isTick =
      loaded !== null &&
      loaded.key === seriesKey &&
      loaded.firstTime === candles[0]!.time &&
      candles.length >= loaded.length &&
      candles.length <= loaded.length + 1

    if (!isTick) {
      // Frame the chart on a new series — and again when the backfill lands.
      //
      // The second half is not belt-and-braces, it is the whole fix. A feed
      // opens with the live bar alone, so a switch to ETH fits ONE candle and
      // the price scale spans a few dollars; the five hundred bars that arrive
      // a moment later are drawn into that scale and the desk is left staring
      // at two enormous blocks with the rest of the history off-screen.
      //
      // Backfill is told apart from a window that has scrolled off the front by
      // WHICH WAY the history moved: earlier first bar means older data was
      // prepended and the chart has never framed this range, later means the
      // feed dropped bars from the front while someone was reading — and
      // re-fitting there would yank the viewport out from under them.
      const isNewSeries = loaded === null || loaded.key !== seriesKey
      const isBackfill = loaded !== null && candles[0]!.time < loaded.firstTime
      reload(isNewSeries || isBackfill)
      return
    }

    try {
      // `update` appends when the time is new and replaces when it is not,
      // which is exactly the candle contract.
      price.update(toBar(last))
      volume.update(toVolumeBar(last))
      loadedRef.current = { ...loaded, length: candles.length }
    } catch {
      // An out-of-order bar is the one case `update` refuses. Reloading the
      // series is the correct repair.
      reload(false)
    }
  }, [candles, symbol, timeframe])

  return (
    <div className="chart-host" data-testid={`chart-${symbol}-${timeframe}`}>
      <div ref={hostRef} className="chart-canvas" />
      {candles === null || candles.length === 0 ? (
        <div className="chart-overlay">
          <FeedFallback
            feed={feed}
            what="candles"
            onRetry={() => retryFeed({ kind: 'candles', symbol, timeframe })}
          />
        </div>
      ) : null}
    </div>
  )
}

/** ms → seconds: lightweight-charts keys intraday series on UTC seconds, and
 *  handing it milliseconds silently produces a chart set in the year 57000. */
function toBar(candle: Candle): {
  time: UTCTimestamp
  open: number
  high: number
  low: number
  close: number
} {
  return {
    time: (candle.time / 1000) as UTCTimestamp,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
  }
}

function toVolumeBar(candle: Candle): { time: UTCTimestamp; value: number; color: string } {
  return {
    time: (candle.time / 1000) as UTCTimestamp,
    value: candle.volume,
    // The volume bar takes the sign of its own candle, so the histogram reads
    // as "which side did the work" rather than as a neutral texture.
    color: candle.close >= candle.open ? 'rgb(var(--up) / 0.45)' : 'rgb(var(--down) / 0.45)',
  }
}
