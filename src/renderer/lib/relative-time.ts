/**
 * "When was this last touched", for a dense list.
 *
 * A saved-workspace rail is scanned, not read: the reader wants to know which
 * row is the one from this morning, and an exact timestamp costs a whole
 * column to answer a question nobody asked. So the recent past is coarse and
 * short — `12m`, `3h`, `2d` — and anything older than a week falls back to an
 * ISO date, which sorts and reads unambiguously and is the form a trader
 * already has in their head.
 *
 * `now` is a parameter rather than a call to the clock so this is a pure
 * function with real tests.
 */
export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return '—'

  const seconds = Math.floor((now - then) / 1000)
  // A clock skew or a file written a moment ago in the future reads as "now"
  // rather than as a negative age.
  if (seconds < 60) return 'now'

  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`

  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`

  return new Date(then).toISOString().slice(0, 10)
}
