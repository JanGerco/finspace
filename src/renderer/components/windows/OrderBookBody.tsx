// The order book — bids, asks, mid, spread.
//
// The depth bar behind each row is the point of this window: a ladder of
// numbers is read one line at a time, a ladder with depth behind it is read as
// a shape. Bars are scaled to the largest CUMULATIVE size on either side, so
// the two halves stay comparable — scaling each side to its own maximum makes a
// thin side look as deep as a heavy one.

import type { JSX } from 'react'
import type { Symbol } from '@shared/primitives'
import type { OrderBookLevel } from '@shared/models/market'
import { useOrderBookFeed } from '@/hooks/useFeed'
import { retryFeed } from '@/stores/marketStore'
import { formatPrice, formatSize } from '@/lib/format'
import { FeedFallback } from './FeedFallback'

export function OrderBookBody({ symbol, depth }: { symbol: Symbol; depth: number }): JSX.Element {
  const feed = useOrderBookFeed(symbol)
  const book = feed?.data ?? null

  if (book === null) {
    return (
      <FeedFallback feed={feed} what="the book" onRetry={() => retryFeed({ kind: 'orderbook', symbol })} />
    )
  }

  const bids = book.bids.slice(0, depth)
  const asks = book.asks.slice(0, depth)
  const cumulative = (levels: OrderBookLevel[]): number[] => {
    let running = 0
    return levels.map((level) => (running += level.size))
  }
  const bidTotals = cumulative(bids)
  const askTotals = cumulative(asks)
  const scale = Math.max(bidTotals.at(-1) ?? 0, askTotals.at(-1) ?? 0, 1)

  return (
    <div className="book" data-testid={`orderbook-${symbol}`}>
      <div className="book-head t-label">
        <span>Price</span>
        <span>Size</span>
        <span>Total</span>
      </div>

      {/* Asks descend toward the spread, so the touch of both sides meets in
          the middle — the arrangement every venue uses and the only one that
          lets you read the spread without hunting for it. */}
      <div className="book-side book-asks">
        {asks
          .map((level, i) => ({ level, total: askTotals[i]! }))
          .reverse()
          .map(({ level, total }) => (
            <Row key={level.price} level={level} total={total} scale={scale} side="ask" />
          ))}
      </div>

      <div className="book-mid">
        <span className="t-num">{formatPrice(book.mid)}</span>
        <span className="t-hint">
          spread {formatPrice(book.spread)} · {book.spreadBps.toFixed(2)} bps
        </span>
      </div>

      <div className="book-side book-bids">
        {bids.map((level, i) => (
          <Row key={level.price} level={level} total={bidTotals[i]!} scale={scale} side="bid" />
        ))}
      </div>
    </div>
  )
}

function Row({
  level,
  total,
  scale,
  side,
}: {
  level: OrderBookLevel
  total: number
  scale: number
  side: 'bid' | 'ask'
}): JSX.Element {
  return (
    <div className="book-row" data-side={side}>
      {/* The bar is a background element, not a border: it has to sit behind
          the digits without moving them. */}
      <span
        className="book-depth"
        style={{ width: `${Math.min(100, (total / scale) * 100)}%` }}
        aria-hidden
      />
      <span className="book-price t-num">{formatPrice(level.price)}</span>
      <span className="t-num">{formatSize(level.size)}</span>
      <span className="t-num text-[rgb(var(--fg-faint))]">{formatSize(total)}</span>
    </div>
  )
}
