import { describe, expect, it } from 'vitest'
import { formatRelativeTime } from './relative-time'

const NOW = Date.parse('2026-08-23T12:00:00.000Z')
const ago = (ms: number): string => new Date(NOW - ms).toISOString()

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe('formatRelativeTime', () => {
  it.each([
    ['seconds', 30 * SECOND, 'now'],
    ['just under a minute', 59 * SECOND, 'now'],
    ['exactly a minute', MINUTE, '1m'],
    ['minutes', 12 * MINUTE, '12m'],
    ['just under an hour', 59 * MINUTE, '59m'],
    ['exactly an hour', HOUR, '1h'],
    ['hours', 3 * HOUR, '3h'],
    ['just under a day', 23 * HOUR, '23h'],
    ['exactly a day', DAY, '1d'],
    ['days', 2 * DAY, '2d'],
    ['just under a week', 6 * DAY, '6d'],
  ])('renders %s as %s', (_label, delta, expected) => {
    expect(formatRelativeTime(ago(delta), NOW)).toBe(expected)
  })

  it('falls back to an ISO date at a week and beyond', () => {
    expect(formatRelativeTime(ago(7 * DAY), NOW)).toBe('2026-08-16')
    expect(formatRelativeTime(ago(400 * DAY), NOW)).toBe('2025-07-19')
  })

  it('reads a future timestamp as now rather than as a negative age', () => {
    // Clock skew between the write and the read; a "-3m" in the rail would
    // look like a bug to the reader and tell them nothing either way.
    expect(formatRelativeTime(ago(-3 * MINUTE), NOW)).toBe('now')
  })

  it('degrades to a dash for a timestamp it cannot parse', () => {
    expect(formatRelativeTime('', NOW)).toBe('—')
    expect(formatRelativeTime('yesterday', NOW)).toBe('—')
  })
})
