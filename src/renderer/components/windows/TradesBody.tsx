// Time & sales — the tape.
//
// The order book beside it shows what is RESTING; this shows what actually
// traded. That is the whole reason it earns a window of its own: a book can be
// deep and never trade, and the two windows disagreeing is information.
//
// Three decisions carry this component:
//
//   * Newest at the TOP. The registry hands back a rolling array with the most
//     recent trade LAST (it trims with `slice(-n)`), so the feed's order is the
//     opposite of the reading order and the reversal happens here rather than
//     being pushed onto the provider.
//   * Colour is the side, and nothing else is coloured. Sage for a buy, brick
//     for a sell — the same pair the candles use, so a green print means the
//     same thing here as it does on the chart.
//   * Size is scaled against the largest print on screen. A tape read line by
//     line is a wall of numbers; a tape with a bar behind it is read as a
//     rhythm, and the one print that was ten times the others is visible
//     without being read at all.

import { useMemo } from 'react'
import type { JSX } from 'react'
import type { Symbol } from '@shared/primitives'
import type { Trade } from '@shared/models/market'
import { useTradeFeed } from '@/hooks/useFeed'
import { retryFeed } from '@/stores/marketStore'
import { formatPrice, formatSize } from '@/lib/format'
import { FeedFallback } from './FeedFallback'

export function TradesBody({ symbol, limit }: { symbol: Symbol; limit: number }): JSX.Element {
  const feed = useTradeFeed(symbol)
  const tape = feed?.data ?? null

  // Reversed and cut once per update rather than per row. `slice` before
  // `reverse` because reverse mutates, and the array in the store is shared.
  const rows = useMemo(
    () => (tape === null ? [] : tape.slice(-limit).reverse()),
    [tape, limit],
  )

  if (tape === null) {
    return (
      <FeedFallback
        feed={feed}
        what="the tape"
        onRetry={() => retryFeed({ kind: 'trades', symbol })}
      />
    )
  }

  // A live feed that has printed nothing is not the same as a feed that has not
  // connected — on a quiet book the difference is minutes, and FeedFallback
  // would claim we are still waiting on the venue.
  if (rows.length === 0) {
    return (
      <div className="win-placeholder" data-testid={`trades-${symbol}`}>
        <span className="t-hint">no prints yet</span>
        <span className="t-hint">(the tape fills as {symbol} trades)</span>
      </div>
    )
  }

  const scale = Math.max(...rows.map((trade) => trade.size), Number.EPSILON)

  return (
    <div className="tape" data-testid={`trades-${symbol}`}>
      <div className="tape-head t-label">
        <span>Time</span>
        <span>Price</span>
        <span>Size</span>
      </div>

      <div className="tape-rows">
        {rows.map((trade) => (
          <TapeRow key={trade.id} trade={trade} scale={scale} />
        ))}
      </div>
    </div>
  )
}

function TapeRow({ trade, scale }: { trade: Trade; scale: number }): JSX.Element {
  return (
    <div className="tape-row" data-side={trade.side}>
      {/* Behind the numbers, not between them: the bar is a texture you read
          peripherally while reading the prices normally. */}
      <span
        className="tape-depth"
        style={{ width: `${Math.min(100, (trade.size / scale) * 100)}%` }}
        aria-hidden
      />
      <span className="t-num text-[rgb(var(--fg-muted))]">{formatClock(trade.ts)}</span>
      <span className="tape-price t-num">{formatPrice(trade.price)}</span>
      <span className="t-num">{formatSize(trade.size)}</span>
    </div>
  )
}

/**
 * HH:MM:SS, local. No date: every print on screen is from the last few minutes,
 * and a date column would be the same eight characters on every row.
 */
function formatClock(ts: number): string {
  const at = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
}
