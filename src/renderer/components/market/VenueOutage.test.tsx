// The desk-wide statement, and — more importantly — everything that must NOT
// produce it.
//
// Half of these tests are counterexamples. A component that collapses six
// windows into one sentence is only as good as its restraint: the day it says
// "hyperliquid unreachable" because one symbol 404'd is the day it becomes a
// thing the user learns to ignore.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import type { FeedError, FeedErrorKind, FeedKeyId, FeedState } from '@shared/models/feed'
import { resetMarketStore, useMarketStore } from '@/stores/marketStore'
import { VenueOutageLine, venueOutage, venueOutageAdvice } from './VenueOutage'

/* ── Feed fixtures ──────────────────────────────────────────────────────── */

function feed(id: FeedKeyId, status: FeedState['status'], error: FeedError | null = null): FeedState {
  const [kind, symbol = 'BTC'] = id.split(':')
  return {
    id,
    key: { kind: kind as 'snapshot', symbol: symbol as 'BTC' },
    kind: kind as 'snapshot',
    status,
    data: null,
    error,
    ts: 0,
  } as FeedState
}

function failed(id: FeedKeyId, kind: FeedErrorKind, message = 'boom'): FeedState {
  return feed(id, 'error', { kind, message, retryable: kind === 'network' || kind === 'upstream' })
}

function feedsOf(...states: FeedState[]): Record<FeedKeyId, FeedState> {
  return Object.fromEntries(states.map((state) => [state.id, state]))
}

const NO_ROUTE = 'market context for BTC: fetch failed — getaddrinfo ENOTFOUND api.hyperliquid.xyz'

/* ── The predicate ──────────────────────────────────────────────────────── */

describe('venueOutage', () => {
  it('fires when two feeds are failing at the transport layer', () => {
    const outage = venueOutage(
      feedsOf(
        failed('snapshot:BTC', 'network', NO_ROUTE),
        failed('orderbook:BTC', 'network', NO_ROUTE),
      ),
    )

    expect(outage).not.toBeNull()
    expect(outage?.down).toBe(2)
    expect(outage?.detail).toBe(NO_ROUTE)
  })

  it('counts the feeds that are down, not the feeds that exist', () => {
    const outage = venueOutage(
      feedsOf(
        failed('snapshot:BTC', 'network'),
        failed('orderbook:BTC', 'network'),
        failed('candles:BTC', 'network'),
        // No REST tape on Hyperliquid, so a trades window never leaves loading
        // during an outage. It is not "down"; it is also not a reason to stay
        // quiet about the five that are.
        feed('trades:BTC', 'loading'),
      ),
    )

    expect(outage?.down).toBe(3)
  })

  it('stays quiet for a single failing feed — the per-window case', () => {
    // The regression this component must never cause. One window, one error,
    // one message in that window: exactly the right behaviour, and what the desk
    // has always done.
    expect(venueOutage(feedsOf(failed('snapshot:SOL', 'network')))).toBeNull()
  })

  it('stays quiet while one feed is still live', () => {
    // A live feed is proof the venue answers. Whatever is wrong, it is not
    // "hyperliquid is unreachable".
    expect(
      venueOutage(
        feedsOf(
          failed('snapshot:BTC', 'network'),
          failed('orderbook:BTC', 'network'),
          feed('candles:BTC', 'live'),
        ),
      ),
    ).toBeNull()
  })

  it('stays quiet when a feed failed with a kind that means the venue replied', () => {
    for (const kind of ['not-found', 'data', 'upstream'] as const) {
      expect(
        venueOutage(
          feedsOf(
            failed('snapshot:BTC', 'network'),
            failed('orderbook:BTC', 'network'),
            failed('candles:BTC', kind),
          ),
        ),
      ).toBeNull()
    }
  })

  it('stays quiet on a desk with nothing open', () => {
    expect(venueOutage({})).toBeNull()
  })

  it('stays quiet while every feed is still loading', () => {
    expect(venueOutage(feedsOf(feed('snapshot:BTC', 'loading'), feed('orderbook:BTC', 'loading'))))
      .toBeNull()
  })

  it('ignores an error state with no error object', () => {
    // Shape-wise possible, so it is handled rather than trusted.
    expect(
      venueOutage(feedsOf(feed('snapshot:BTC', 'error'), failed('orderbook:BTC', 'network'))),
    ).toBeNull()
  })
})

/* ── The advice ─────────────────────────────────────────────────────────── */

describe('venueOutageAdvice', () => {
  it('offers the fixture venue in a dev run', () => {
    expect(venueOutageAdvice(true)).toContain('npm run dev:fixture')
  })

  it('never mentions npm in a packaged build', () => {
    // There is no npm script inside a packaged app, and telling a trader whose
    // desk just went dark to run a package manager is worse than saying nothing.
    const advice = venueOutageAdvice(false)
    expect(advice).not.toContain('npm')
    expect(advice).not.toContain('dev:fixture')
    expect(advice).toContain('network')
  })
})

/* ── The strip ──────────────────────────────────────────────────────────── */

function installBridge(): { retried: unknown[] } {
  const retried: unknown[] = []
  ;(window as unknown as { api: unknown }).api = {
    market: {
      source: () => new Promise<'live'>(() => undefined),
      subscribe: () => Promise.resolve(null),
      unsubscribe: () => Promise.resolve(null),
      retry: (key: unknown) => {
        retried.push(key)
        return Promise.resolve(null)
      },
      fetch: () => Promise.resolve({ kind: 'symbols', symbols: [] }),
      onUpdate: () => () => undefined,
    },
  }
  return { retried }
}

function setFeeds(...states: FeedState[]): void {
  act(() => {
    useMarketStore.setState({ feeds: feedsOf(...states) })
  })
}

beforeEach(() => {
  resetMarketStore()
})

afterEach(() => {
  act(() => resetMarketStore())
  delete (window as unknown as { api?: unknown }).api
})

describe('VenueOutageLine', () => {
  it('renders nothing at all when there is no outage', () => {
    render(<VenueOutageLine />)
    setFeeds(feed('snapshot:BTC', 'live'))
    expect(screen.queryByTestId('venue-outage')).toBeNull()
  })

  it('names the venue and the number of feeds down', () => {
    render(<VenueOutageLine />)
    act(() => {
      useMarketStore.setState({ source: 'live' })
    })
    setFeeds(failed('snapshot:BTC', 'network', NO_ROUTE), failed('orderbook:BTC', 'network'))

    const line = screen.getByTestId('venue-outage')
    expect(line.textContent).toContain('hyperliquid unreachable')
    expect(line.textContent).toContain('2 feeds down')
  })

  it('keeps the underlying reason available without printing it', () => {
    render(<VenueOutageLine />)
    setFeeds(failed('snapshot:BTC', 'network', NO_ROUTE), failed('orderbook:BTC', 'network'))

    // The reason is already on screen once per window; the strip carries it as a
    // tooltip so the desk-wide line stays one short sentence.
    expect(screen.getByTitle(NO_ROUTE)).toBeTruthy()
    expect(screen.getByTestId('venue-outage').textContent).not.toContain('ENOTFOUND')
  })

  it('does not name a venue it is not talking to', () => {
    render(<VenueOutageLine />)
    act(() => {
      useMarketStore.setState({ source: null })
    })
    setFeeds(failed('snapshot:BTC', 'network'), failed('orderbook:BTC', 'network'))

    expect(screen.getByTestId('venue-outage').textContent).toContain('market data unreachable')
  })

  it('retries every failed feed from one click', () => {
    const bridge = installBridge()
    render(<VenueOutageLine />)
    setFeeds(
      failed('snapshot:BTC', 'network'),
      failed('orderbook:BTC', 'network'),
      failed('candles:BTC', 'network'),
    )

    act(() => {
      screen.getByRole('button', { name: /retry all/i }).click()
    })

    expect(bridge.retried).toHaveLength(3)
  })

  it('disappears the moment the venue answers again', () => {
    render(<VenueOutageLine />)
    setFeeds(failed('snapshot:BTC', 'network'), failed('orderbook:BTC', 'network'))
    expect(screen.queryByTestId('venue-outage')).not.toBeNull()

    setFeeds(feed('snapshot:BTC', 'live'), failed('orderbook:BTC', 'network'))
    expect(screen.queryByTestId('venue-outage')).toBeNull()
  })

  it('shows the dev hint under the test runner, which is a dev build', () => {
    // Not a tautology: this is the wiring check. `import.meta.env.DEV` is
    // substituted by Vite, vitest runs in a dev-mode transform, and if that
    // read ever silently became undefined this is the test that notices —
    // packaged wording appearing in a dev run is exactly the failure mode.
    render(<VenueOutageLine />)
    setFeeds(failed('snapshot:BTC', 'network'), failed('orderbook:BTC', 'network'))

    expect(screen.getByTestId('venue-outage').textContent).toContain(
      venueOutageAdvice(import.meta.env.DEV),
    )
    expect(import.meta.env.DEV).toBe(true)
  })

  it('survives a feed store that changes shape underneath it', () => {
    // A window closing during an outage drops its key; the strip must recount
    // rather than hold a number from a desk that no longer exists.
    render(<VenueOutageLine />)
    setFeeds(
      failed('snapshot:BTC', 'network'),
      failed('orderbook:BTC', 'network'),
      failed('candles:BTC', 'network'),
    )
    expect(screen.getByTestId('venue-outage').textContent).toContain('3 feeds down')

    setFeeds(failed('snapshot:BTC', 'network'), failed('orderbook:BTC', 'network'))
    expect(screen.getByTestId('venue-outage').textContent).toContain('2 feeds down')
  })
})

describe('no bridge', () => {
  it('renders the strip and its button without one', () => {
    // The test renderer has no preload, and neither does a browser tab.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(<VenueOutageLine />)
    setFeeds(failed('snapshot:BTC', 'network'), failed('orderbook:BTC', 'network'))

    expect(() =>
      act(() => {
        screen.getByRole('button', { name: /retry all/i }).click()
      }),
    ).not.toThrow()
    spy.mockRestore()
  })
})
