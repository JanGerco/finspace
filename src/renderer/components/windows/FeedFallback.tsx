// What a window shows when it has no data yet, or has lost its feed.
//
// This exists so every window states the same four things the same way:
// connecting, waiting, stale-behind-an-error, and dead. Failures have to
// be visible and recoverable rather than silent; a window that renders
// nothing while its feed is down is indistinguishable from one that is working
// and has nothing to say.

import type { JSX } from 'react'
import type { FeedKind, FeedState } from '@shared/models/feed'
import { cn } from '@/lib/cn'

interface FeedFallbackProps<K extends FeedKind> {
  feed: FeedState<K> | null
  /** What this window would be showing — "candles", "the book". Named so the
   *  empty state says something specific rather than "no data". */
  what: string
  onRetry?: () => void
}

export function FeedFallback<K extends FeedKind>({
  feed,
  what,
  onRetry,
}: FeedFallbackProps<K>): JSX.Element {
  // No entry at all: the subscribe has been sent, main has not replied yet.
  const status = feed === null ? 'connecting' : feed.status
  const message =
    status === 'error'
      ? (feed?.error?.message ?? 'feed failed')
      : status === 'connecting'
        ? `connecting — ${what}`
        : `waiting for ${what}`

  return (
    <div className="win-placeholder" data-testid="feed-fallback" data-status={status}>
      <span className={cn('t-hint', status === 'error' && 'text-[rgb(var(--alert))]')}>
        {message}
      </span>
      {status === 'error' && (feed?.error?.retryable ?? false) ? (
        <span className="t-hint">retrying…</span>
      ) : null}
      {status === 'error' && onRetry ? (
        <button type="button" className="btn mt-1" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  )
}

/** A feed that is up but whose last value is old. Rendered as a badge beside
 *  the data rather than instead of it — a stale price is still information, and
 *  blanking it is worse than labelling it. */
export function StaleBadge({ ts, thresholdMs = 15_000 }: { ts: number; thresholdMs?: number }): JSX.Element | null {
  const age = Date.now() - ts
  if (!Number.isFinite(age) || age < thresholdMs) return null
  return (
    <span className="t-hint text-[rgb(var(--warn))]" title={`last update ${Math.round(age / 1000)}s ago`}>
      stale {Math.round(age / 1000)}s
    </span>
  )
}
