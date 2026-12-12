// Market stats — price, 24h change, 24h volume, funding, open interest.
//
// One feed, one window: the snapshot key carries quote + funding + OI together
// because the venue publishes them together, so this window makes exactly one
// subscription and never shows a price from one instant beside funding from
// another.

import type { JSX } from 'react'
import type { Symbol } from '@shared/primitives'
import { useSnapshotFeed } from '@/hooks/useFeed'
import { retryFeed } from '@/stores/marketStore'
import {
  formatCount,
  formatPct,
  formatPrice,
  formatUsdCompact,
  signClass,
} from '@/lib/format'
import { cn } from '@/lib/cn'
import { FeedFallback } from './FeedFallback'

export function MarketStatsBody({ symbol }: { symbol: Symbol }): JSX.Element {
  const feed = useSnapshotFeed(symbol)
  const data = feed?.data ?? null

  if (data === null) {
    return (
      <FeedFallback feed={feed} what="market stats" onRetry={() => retryFeed({ kind: 'snapshot', symbol })} />
    )
  }

  const { quote, funding, openInterest } = data
  const fundingSign = signClass(funding.rate)

  return (
    <div className="stat-body" data-testid={`market-stats-${symbol}`}>
      {/* The price is the window's headline and gets the only large type in
          it. Everything else is a supporting row. */}
      <div className="stat-hero">
        <span className="stat-price t-num">{formatPrice(quote.price)}</span>
        <span className={cn('t-num', signClass(quote.change24h))}>
          {formatPct(quote.changePct24h)}
        </span>
        <span className={cn('t-hint', signClass(quote.change24h))}>
          {quote.change24h >= 0 ? '+' : '−'}
          {formatPrice(Math.abs(quote.change24h))} 24h
        </span>
      </div>

      <dl className="stat-grid">
        <Stat label="Mark" value={formatPrice(quote.markPrice)} />
        <Stat label="Oracle" value={formatPrice(quote.oraclePrice)} />
        <Stat label="24h vol" value={formatUsdCompact(quote.volume24hUsd)} />
        <Stat label={`24h vol ${symbol}`} value={formatCount(quote.volume24hBase)} />
        <Stat
          label={`Funding ${funding.intervalHours}h`}
          value={formatPct(funding.rate, 4)}
          tone={fundingSign}
        />
        <Stat label="Funding APR" value={formatPct(funding.annualizedRate, 2)} tone={fundingSign} />
        <Stat label="Open interest" value={formatUsdCompact(openInterest.openInterestUsd)} />
        <Stat label={`OI ${symbol}`} value={formatCount(openInterest.openInterest)} />
      </dl>
    </div>
  )
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone?: '' | 'v-up' | 'v-down'
}): JSX.Element {
  return (
    <div className="stat-cell">
      <dt className="t-label">{label}</dt>
      <dd className={cn('t-num m-0', tone)}>{value}</dd>
    </div>
  )
}
