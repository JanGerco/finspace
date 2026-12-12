// Derivatives — funding rate and open interest.
//
// Funding gets a history chart and open interest does not, and that asymmetry
// is a fact about the venue rather than a shortcut: Hyperliquid publishes
// realized funding hourly, but exposes only CURRENT open interest. An OI trend
// would have to be accumulated from our own polling, so this window shows OI as
// a value and says nothing about where it has been.

import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import type { Symbol } from '@shared/primitives'
import type { FundingHistoryPoint } from '@shared/models/market'
import type { DerivativesConfig } from '@shared/workspace'
import { useSnapshotFeed } from '@/hooks/useFeed'
import { retryFeed } from '@/stores/marketStore'
import { formatCount, formatPct, formatUsdCompact, signClass } from '@/lib/format'
import { cn } from '@/lib/cn'
import { FeedFallback } from './FeedFallback'

/** How far back the funding chart looks. A week of hourly points is 168 bars —
 *  enough to see a regime, few enough to draw as bars rather than a line. */
const LOOKBACK_MS = 7 * 24 * 3_600_000

/** Realized funding only changes hourly; refetching faster is pure waste. */
const REFRESH_MS = 60_000

export function DerivativesBody({
  symbol,
  mode,
}: {
  symbol: Symbol
  mode: DerivativesConfig['mode']
}): JSX.Element {
  const feed = useSnapshotFeed(symbol)
  const data = feed?.data ?? null
  const history = useFundingHistory(symbol, mode !== 'open-interest')

  if (data === null) {
    return (
      <FeedFallback feed={feed} what="derivatives" onRetry={() => retryFeed({ kind: 'snapshot', symbol })} />
    )
  }

  const { funding, openInterest } = data
  const tone = signClass(funding.rate)

  return (
    <div className="stat-body" data-testid={`derivatives-${symbol}`}>
      {mode !== 'open-interest' ? (
        <>
          <div className="stat-hero">
            <span className={cn('stat-price t-num', tone)}>{formatPct(funding.rate, 4)}</span>
            <span className="t-hint">per {funding.intervalHours}h</span>
            <span className={cn('t-num', tone)}>{formatPct(funding.annualizedRate, 1)} APR</span>
          </div>
          {/* Direction stated in words. A negative funding rate meaning "shorts
              pay longs" is the kind of thing a trader knows and a screenshot
              reader does not. */}
          <p className="t-hint m-0 px-3">
            {funding.rate >= 0 ? 'longs pay shorts' : 'shorts pay longs'}
            {funding.premium !== null ? ` · premium ${formatPct(funding.premium, 3)}` : ''}
          </p>
          <FundingHistoryChart points={history} />
        </>
      ) : null}

      {mode !== 'funding' ? (
        <dl className="stat-grid">
          <div className="stat-cell">
            <dt className="t-label">Open interest</dt>
            <dd className="t-num m-0">{formatUsdCompact(openInterest.openInterestUsd)}</dd>
          </div>
          <div className="stat-cell">
            <dt className="t-label">OI {symbol}</dt>
            <dd className="t-num m-0">{formatCount(openInterest.openInterest)}</dd>
          </div>
        </dl>
      ) : null}
    </div>
  )
}

/** One-shot, not a subscription: realized funding is history, and history does
 *  not stream. It refreshes on a slow timer of its own. */
function useFundingHistory(symbol: Symbol, enabled: boolean): FundingHistoryPoint[] | null {
  const [points, setPoints] = useState<FundingHistoryPoint[] | null>(null)

  useEffect(() => {
    if (!enabled) return
    let live = true
    const load = async (): Promise<void> => {
      const result = await window.api?.market?.fetch({
        kind: 'funding-history',
        symbol,
        lookbackMs: LOOKBACK_MS,
      })
      // A window that lost the race with its own unmount must not setState.
      if (!live || result === undefined) return
      if ('error' in result) {
        setPoints([])
        return
      }
      if (result.kind === 'funding-history') setPoints(result.points)
    }

    void load()
    const timer = setInterval(() => void load(), REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [symbol, enabled])

  return points
}

/**
 * Funding history as a zero-centred bar chart. Inline SVG rather than a chart
 * library: it is 168 rectangles around an axis, and pulling lightweight-charts
 * in here would mean a second charting idiom for a sparkline.
 */
function FundingHistoryChart({ points }: { points: FundingHistoryPoint[] | null }): JSX.Element {
  if (points === null) return <div className="funding-chart t-hint">loading funding history…</div>
  if (points.length === 0) {
    // A venue that keeps no history is a real answer, and must not render as
    // a flat line at zero — that would read as "funding was zero all week".
    return <div className="funding-chart t-hint">no funding history published</div>
  }

  const peak = Math.max(...points.map((p) => Math.abs(p.rate)), 1e-9)
  const width = 100
  const height = 30
  const barWidth = width / points.length

  return (
    <svg
      className="funding-chart"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`funding rate, last ${points.length} hours`}
    >
      <line
        x1={0}
        x2={width}
        y1={height / 2}
        y2={height / 2}
        stroke="rgb(var(--border-strong))"
        strokeWidth={0.4}
      />
      {points.map((point, i) => {
        const magnitude = (Math.abs(point.rate) / peak) * (height / 2 - 1)
        return (
          <rect
            key={point.time}
            x={i * barWidth}
            // Bars grow away from the axis in both directions, so the sign is
            // legible without reading a single number.
            y={point.rate >= 0 ? height / 2 - magnitude : height / 2}
            width={Math.max(barWidth * 0.7, 0.35)}
            height={Math.max(magnitude, 0.3)}
            fill={point.rate >= 0 ? 'rgb(var(--up))' : 'rgb(var(--down))'}
          />
        )
      })}
    </svg>
  )
}
