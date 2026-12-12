// The renderer's refcount. Feed sharing is enforced in main, but a renderer that
// subscribes per RENDER rather than per window would flood the bridge before
// main ever got the chance to dedupe.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FeedState } from '@shared/models/feed'
import {
  acquireFeed,
  releaseFeed,
  resetMarketStore,
  retryAllFailedFeeds,
  retryFeed,
  useMarketStore,
} from './marketStore'
import { asSymbol } from '@shared/primitives'

interface Bridge {
  subscribed: unknown[]
  unsubscribed: unknown[]
  retried: unknown[]
  push: (state: FeedState) => void
  listeners: number
}

function installBridge(source: 'live' | 'fixture' = 'fixture'): Bridge {
  const bridge: Bridge = {
    subscribed: [],
    unsubscribed: [],
    retried: [],
    push: () => undefined,
    listeners: 0,
  }

  ;(window as unknown as { api: unknown }).api = {
    market: {
      source: () => Promise.resolve(source),
      subscribe: (key: unknown) => {
        bridge.subscribed.push(key)
        return Promise.resolve(null)
      },
      unsubscribe: (key: unknown) => {
        bridge.unsubscribed.push(key)
        return Promise.resolve(null)
      },
      retry: (key: unknown) => {
        bridge.retried.push(key)
        return Promise.resolve(null)
      },
      fetch: () => Promise.resolve({ kind: 'symbols', symbols: [] }),
      onUpdate: (listener: (state: FeedState) => void) => {
        bridge.listeners += 1
        bridge.push = listener
        return () => {
          bridge.listeners -= 1
        }
      },
    },
  }

  return bridge
}

const BTC_SNAPSHOT: FeedState<'snapshot'> = {
  id: 'snapshot:BTC',
  key: { kind: 'snapshot', symbol: asSymbol('BTC') },
  kind: 'snapshot',
  status: 'live',
  data: null,
  error: null,
  ts: 1_700_000_000_000,
}

beforeEach(() => {
  resetMarketStore()
})

afterEach(() => {
  resetMarketStore()
  delete (window as unknown as { api?: unknown }).api
})

describe('feed refcounting', () => {
  it('subscribes upstream once, however many windows want the key', () => {
    const bridge = installBridge()
    const key = { kind: 'snapshot', symbol: asSymbol('BTC') } as const

    acquireFeed(key)
    acquireFeed(key)
    acquireFeed(key)

    expect(bridge.subscribed).toHaveLength(1)
    expect(bridge.listeners).toBe(1)
  })

  it('unsubscribes only when the last window lets go', () => {
    const bridge = installBridge()
    const key = { kind: 'snapshot', symbol: asSymbol('BTC') } as const

    acquireFeed(key)
    acquireFeed(key)
    releaseFeed(key)
    expect(bridge.unsubscribed).toHaveLength(0)

    releaseFeed(key)
    expect(bridge.unsubscribed).toEqual([key])
  })

  it('treats different symbols as different keys', () => {
    const bridge = installBridge()
    acquireFeed({ kind: 'snapshot', symbol: asSymbol('BTC') })
    acquireFeed({ kind: 'snapshot', symbol: asSymbol('ETH') })
    expect(bridge.subscribed).toHaveLength(2)
  })

  it('treats a candles key as per-timeframe', () => {
    const bridge = installBridge()
    acquireFeed({ kind: 'candles', symbol: asSymbol('BTC'), timeframe: '1m' })
    acquireFeed({ kind: 'candles', symbol: asSymbol('BTC'), timeframe: '1h' })
    expect(bridge.subscribed).toHaveLength(2)
  })

  it('files an update under its own id', () => {
    const bridge = installBridge()
    acquireFeed({ kind: 'snapshot', symbol: asSymbol('BTC') })
    bridge.push(BTC_SNAPSHOT)
    expect(useMarketStore.getState().feeds['snapshot:BTC']?.status).toBe('live')
  })

  it('drops the cached value when the last window closes', () => {
    const bridge = installBridge()
    const key = { kind: 'snapshot', symbol: asSymbol('BTC') } as const

    acquireFeed(key)
    bridge.push(BTC_SNAPSHOT)
    releaseFeed(key)

    // A window reopened later must show "connecting", not a price from an hour
    // ago rendered as if it were current.
    expect(useMarketStore.getState().feeds['snapshot:BTC']).toBeUndefined()
  })

  it('reports the data source once it is known', async () => {
    installBridge('fixture')
    expect(useMarketStore.getState().source).toBeNull()

    acquireFeed({ kind: 'snapshot', symbol: asSymbol('BTC') })
    await vi.waitFor(() => expect(useMarketStore.getState().source).toBe('fixture'))
  })

  it('forwards a retry for the key that failed', () => {
    const bridge = installBridge()
    retryFeed({ kind: 'orderbook', symbol: asSymbol('SOL') })
    expect(bridge.retried).toEqual([{ kind: 'orderbook', symbol: 'SOL' }])
  })
})

/* One click instead of six. The desk-wide Retry (components/market/VenueOutage)
   has no key of its own to retry — it is a statement about all of them — so it
   asks the store, which is the only thing that knows what is currently open and
   which of those are actually broken. */
describe('retry all', () => {
  function errored(id: string, status: FeedState['status'] = 'error'): FeedState {
    const [kind, symbol = 'BTC'] = id.split(':')
    return {
      id,
      key: { kind, symbol },
      kind,
      status,
      data: null,
      error: status === 'error' ? { kind: 'network', message: 'fetch failed', retryable: true } : null,
      ts: 0,
    } as unknown as FeedState
  }

  it('retries every failed feed and reports how many', () => {
    const bridge = installBridge('live')
    useMarketStore.setState({
      feeds: {
        'snapshot:BTC': errored('snapshot:BTC'),
        'orderbook:BTC': errored('orderbook:BTC'),
      },
    })

    expect(retryAllFailedFeeds()).toBe(2)
    expect(bridge.retried).toEqual([
      { kind: 'snapshot', symbol: 'BTC' },
      { kind: 'orderbook', symbol: 'BTC' },
    ])
  })

  it('leaves the healthy feeds alone', () => {
    // Retrying a live feed is a no-op in main, but asking for it would make the
    // count meaningless and the intent unreadable.
    const bridge = installBridge('live')
    useMarketStore.setState({
      feeds: {
        'snapshot:BTC': errored('snapshot:BTC'),
        'candles:BTC': errored('candles:BTC', 'live'),
        'trades:BTC': errored('trades:BTC', 'loading'),
      },
    })

    expect(retryAllFailedFeeds()).toBe(1)
    expect(bridge.retried).toEqual([{ kind: 'snapshot', symbol: 'BTC' }])
  })

  it('is nothing to retry on an empty desk', () => {
    const bridge = installBridge('live')
    expect(retryAllFailedFeeds()).toBe(0)
    expect(bridge.retried).toEqual([])
  })

  it('is a no-op with no bridge', () => {
    useMarketStore.setState({ feeds: { 'snapshot:BTC': errored('snapshot:BTC') } })
    expect(retryAllFailedFeeds()).toBe(0)
  })
})

describe('with no bridge', () => {
  it('is a no-op rather than a crash', () => {
    // The test renderer has no preload, and a window whose feed never arrives
    // is a state every body already renders.
    expect(() => {
      acquireFeed({ kind: 'snapshot', symbol: asSymbol('BTC') })
      releaseFeed({ kind: 'snapshot', symbol: asSymbol('BTC') })
      retryFeed({ kind: 'snapshot', symbol: asSymbol('BTC') })
    }).not.toThrow()
    expect(useMarketStore.getState().feeds).toEqual({})
  })
})
