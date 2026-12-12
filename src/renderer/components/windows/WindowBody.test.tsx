// The windows, against a feed.
//
// These render the real bodies over a fake bridge, which is the only place the
// whole renderer path is exercised end to end: window type → resolved context →
// feed key → subscription → numbers on screen. The values pushed here are
// hand-written rather than taken from the fixture venue, so a change to the
// synthetic price path cannot quietly rewrite what these assert.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import type { AccountState } from '@shared/models/account'
import type { MarketSnapshot, OrderBook, Trade } from '@shared/models/market'
import type { FeedState } from '@shared/models/feed'
import { createWindow, createWorkspace, resolveWindowContext } from '@shared/workspace'
import type { CreateWindowInput, FinancialWindow, Workspace } from '@shared/workspace'
import { useAccountStore } from '@/stores/accountStore'
import { resetMarketStore } from '@/stores/marketStore'
import { WindowBody } from './WindowBody'
import { asSymbol } from '@shared/primitives'

const ADDRESS = '0x1234567890abcdef1234567890abcdef12345678'

let push: (state: FeedState) => void = () => undefined
let subscribed: unknown[] = []

function installBridge(): void {
  subscribed = []
  ;(window as unknown as { api: unknown }).api = {
    market: {
      // Deliberately never resolves: these tests are about windows, not about
      // the status bar's badge, and a late store write outside act() is noise.
      source: () => new Promise<'fixture'>(() => undefined),
      subscribe: (key: unknown) => {
        subscribed.push(key)
        return Promise.resolve(null)
      },
      unsubscribe: () => Promise.resolve(null),
      retry: () => Promise.resolve(null),
      fetch: () => Promise.resolve({ kind: 'funding-history', points: [] }),
      onUpdate: (listener: (state: FeedState) => void) => {
        push = listener
        return () => undefined
      },
    },
  }
}

const SNAPSHOT: MarketSnapshot = {
  symbol: asSymbol('BTC'),
  venue: 'hyperliquid',
  quote: {
    symbol: asSymbol('BTC'),
    venue: 'hyperliquid',
    price: 112_431.4,
    markPrice: 112_433.6,
    oraclePrice: 112_420.1,
    prevDayPrice: 109_000,
    change24h: 3_431.4,
    changePct24h: 0.031481,
    volume24hUsd: 1_940_000_000,
    volume24hBase: 17_254.31,
    ts: 1_700_000_000_000,
  },
  funding: {
    symbol: asSymbol('BTC'),
    venue: 'hyperliquid',
    rate: 0.0000125,
    intervalHours: 1,
    annualizedRate: 0.1095,
    premium: 0.0001,
    ts: 1_700_000_000_000,
  },
  openInterest: {
    symbol: asSymbol('BTC'),
    venue: 'hyperliquid',
    openInterest: 24_812.4,
    openInterestUsd: 2_790_000_000,
    ts: 1_700_000_000_000,
  },
}

const BOOK: OrderBook = {
  symbol: asSymbol('BTC'),
  venue: 'hyperliquid',
  bids: [
    { price: 112_430, size: 1.5, orders: 3 },
    { price: 112_420, size: 2.5, orders: 5 },
  ],
  asks: [
    { price: 112_440, size: 1.2, orders: 2 },
    { price: 112_450, size: 3.4, orders: 7 },
  ],
  mid: 112_435,
  spread: 10,
  spreadBps: 0.89,
  ts: 1_700_000_000_000,
}

const TAPE: Trade[] = [
  { symbol: asSymbol('BTC'), venue: 'hyperliquid', price: 112_430.5, size: 0.25, side: 'buy', id: 't1', ts: 1_700_000_000_000 },
  { symbol: asSymbol('BTC'), venue: 'hyperliquid', price: 112_431.0, size: 4.0, side: 'sell', id: 't2', ts: 1_700_000_001_000 },
  { symbol: asSymbol('BTC'), venue: 'hyperliquid', price: 112_429.5, size: 1.0, side: 'buy', id: 't3', ts: 1_700_000_002_000 },
]

function pushTape(trades: Trade[] = TAPE): void {
  act(() => {
    push({
      id: 'trades:BTC',
      key: { kind: 'trades', symbol: asSymbol('BTC') },
      kind: 'trades',
      status: 'live',
      data: trades,
      error: null,
      ts: 1_700_000_002_000,
    })
  })
}

const ACCOUNT: AccountState = {
  summary: {
    address: ADDRESS,
    venue: 'hyperliquid',
    accountValue: 184_500.5,
    totalNotionalPosition: 300_000,
    totalMarginUsed: 60_000,
    maintenanceMarginUsed: 18_000,
    withdrawable: 124_500.5,
    ts: 1_700_000_000_000,
  },
  positions: [
    {
      symbol: asSymbol('BTC'),
      venue: 'hyperliquid',
      side: 'long',
      size: 1.85,
      entryPrice: 108_420,
      markPrice: 112_431.4,
      notionalUsd: 208_000,
      unrealizedPnl: 7_421.09,
      returnOnEquity: 0.18,
      leverage: 5,
      marginMode: 'cross',
      liquidationPrice: null,
      marginUsed: 41_600,
      maxLeverage: 40,
    },
    {
      symbol: asSymbol('SOL'),
      venue: 'hyperliquid',
      side: 'short',
      size: 1_250,
      entryPrice: 212.84,
      markPrice: 205.1,
      notionalUsd: 256_375,
      unrealizedPnl: 9_675,
      returnOnEquity: 0.11,
      leverage: 3,
      marginMode: 'isolated',
      liquidationPrice: 278.1,
      maxLeverage: 20,
      marginUsed: 85_458,
    },
  ],
}

/** Build one window through the reducer, so no test can assert against a
 *  window shape the real code would never produce. */
function windowOf(input: CreateWindowInput): { window: FinancialWindow; workspace: Workspace } {
  const outcome = createWindow(createWorkspace({ name: 'test' }), input, { createdBy: 'user' })
  if (!outcome.result.ok) throw new Error(outcome.result.message)
  return { window: outcome.workspace.windows[0]!, workspace: outcome.workspace }
}

function renderWindow(input: CreateWindowInput): void {
  const { window: financialWindow, workspace } = windowOf(input)
  render(
    <WindowBody
      window={financialWindow}
      resolved={resolveWindowContext(financialWindow, workspace)}
    />,
  )
}

beforeEach(() => {
  resetMarketStore()
  // The account is app state now, so it survives everything a desk does — which
  // means a test that adds one has to take it back off again.
  useAccountStore.setState({ address: null, hydrated: true, error: null })
  installBridge()
})

afterEach(() => {
  // Inside act: this afterEach runs BEFORE testing-library's own cleanup, so
  // the components are still mounted and dropping the feeds re-renders them.
  act(() => resetMarketStore())
  delete (window as unknown as { api?: unknown }).api
})

describe('market stats', () => {
  it('subscribes to the snapshot key for its resolved symbol', () => {
    renderWindow({ type: 'market-stats' })
    expect(subscribed).toEqual([{ kind: 'snapshot', symbol: 'BTC' }])
  })

  it('says what it is waiting for before the feed arrives', () => {
    renderWindow({ type: 'market-stats' })
    expect(screen.getByTestId('feed-fallback').textContent).toContain('market stats')
  })

  it('renders price, change, volume, funding and open interest', () => {
    renderWindow({ type: 'market-stats' })
    act(() => {
      push({
        id: 'snapshot:BTC',
        key: { kind: 'snapshot', symbol: asSymbol('BTC') },
        kind: 'snapshot',
        status: 'live',
        data: SNAPSHOT,
        error: null,
        ts: SNAPSHOT.quote.ts,
      })
    })

    const text = screen.getByTestId('market-stats-BTC').textContent ?? ''
    expect(text).toContain('112,431.4')
    expect(text).toContain('+3.15%')
    expect(text).toContain('$1.94B')
    expect(text).toContain('$2.79B')
  })
})

describe('order book', () => {
  it('renders both sides, the mid and the spread', () => {
    renderWindow({ type: 'orderbook' })
    act(() => {
      push({
        id: 'orderbook:BTC',
        key: { kind: 'orderbook', symbol: asSymbol('BTC') },
        kind: 'orderbook',
        status: 'live',
        data: BOOK,
        error: null,
        ts: BOOK.ts,
      })
    })

    const text = screen.getByTestId('orderbook-BTC').textContent ?? ''
    expect(text).toContain('112,430.0')
    expect(text).toContain('112,440.0')
    expect(text).toContain('112,435.0')
    expect(text).toContain('0.89 bps')
  })
})

describe('positions', () => {
  it('asks for an address instead of showing an empty table', () => {
    renderWindow({ type: 'positions' })
    expect(screen.getByTestId('positions-no-account')).toBeTruthy()
    // No address means no key: subscribing to `account:` would be a request
    // main is required to reject.
    expect(subscribed).toEqual([])
  })

  it('subscribes once an account has been added', () => {
    act(() => {
      useAccountStore.setState({ address: ADDRESS })
    })
    renderWindow({ type: 'positions', config: { followsWorkspaceSymbol: false } })
    expect(subscribed).toEqual([{ kind: 'account', address: ADDRESS }])
  })

  it('renders the book with PnL, and no liquidation price for a cross lot', () => {
    act(() => {
      useAccountStore.setState({ address: ADDRESS })
    })
    renderWindow({ type: 'positions', config: { followsWorkspaceSymbol: false } })
    act(() => {
      push({
        id: `account:${ADDRESS}`,
        key: { kind: 'account', address: ADDRESS },
        kind: 'account',
        status: 'live',
        data: ACCOUNT,
        error: null,
        ts: ACCOUNT.summary.ts,
      })
    })

    expect(screen.getByTestId('position-BTC').textContent).toContain('+$7,421.09')
    expect(screen.getByTestId('position-BTC').textContent).toContain('LONG')
    expect(screen.getByTestId('position-SOL').textContent).toContain('SHORT')
    // A cross position genuinely has none; 0 would read as imminent.
    expect(screen.getByTestId('position-BTC').textContent).toContain('—')
    expect(screen.getByTestId('position-SOL').textContent).toContain('278.10')
  })

  it('narrows to the workspace symbol when configured to follow it', () => {
    act(() => {
      useAccountStore.setState({ address: ADDRESS })
    })
    renderWindow({ type: 'positions' })
    act(() => {
      push({
        id: `account:${ADDRESS}`,
        key: { kind: 'account', address: ADDRESS },
        kind: 'account',
        status: 'live',
        data: ACCOUNT,
        error: null,
        ts: ACCOUNT.summary.ts,
      })
    })

    expect(screen.getByTestId('position-BTC')).toBeTruthy()
    expect(screen.queryByTestId('position-SOL')).toBeNull()
  })
})

describe('failures', () => {
  it('shows the message the feed itself reported, not a generic error', () => {
    renderWindow({ type: 'market-stats' })
    act(() => {
      push({
        id: 'snapshot:BTC',
        key: { kind: 'snapshot', symbol: asSymbol('BTC') },
        kind: 'snapshot',
        status: 'error',
        data: null,
        error: { kind: 'upstream', message: 'hyperliquid: 503', retryable: true },
        ts: 0,
      })
    })

    const fallback = screen.getByTestId('feed-fallback')
    expect(fallback.getAttribute('data-status')).toBe('error')
    expect(fallback.textContent).toContain('hyperliquid: 503')
  })
})

/* ── Time & sales ────────────────────────────────────────────────────────
   The tape replaced the agent window on the desk. These cover the two things
   that are genuinely its own: reading order, and the difference between a feed
   that has not arrived and one that has arrived empty.                       */

describe('time & sales', () => {
  it('subscribes to the trades key for its resolved symbol', () => {
    renderWindow({ type: 'trades' })
    expect(subscribed).toEqual([{ kind: 'trades', symbol: 'BTC' }])
  })

  it('says what it is waiting for before the feed arrives', () => {
    renderWindow({ type: 'trades' })
    expect(screen.getByTestId('feed-fallback').textContent).toContain('the tape')
  })

  it('prints newest first, reversing the order the registry keeps', () => {
    renderWindow({ type: 'trades' })
    pushTape()

    const rows = screen.getByTestId('trades-BTC').querySelectorAll('.tape-row')
    expect(rows).toHaveLength(3)
    // t3 is last in the feed and must be first on screen.
    expect(rows[0]!.textContent).toContain('112,429.5')
    expect(rows[2]!.textContent).toContain('112,430.5')
  })

  it('colours a print by its side', () => {
    renderWindow({ type: 'trades' })
    pushTape()

    const sides = [...screen.getByTestId('trades-BTC').querySelectorAll('.tape-row')].map((row) =>
      row.getAttribute('data-side'),
    )
    expect(sides).toEqual(['buy', 'sell', 'buy'])
  })

  it('keeps only the configured number of prints', () => {
    renderWindow({ type: 'trades', config: { limit: 5 } })
    pushTape([...TAPE, ...TAPE.map((t) => ({ ...t, id: `${t.id}b` }))])

    expect(screen.getByTestId('trades-BTC').querySelectorAll('.tape-row')).toHaveLength(5)
  })

  it('distinguishes a quiet tape from one that has not connected', () => {
    renderWindow({ type: 'trades' })
    pushTape([])

    // Not the fallback: the feed IS live, the book is just quiet, and claiming
    // we are still waiting on the venue would be untrue.
    expect(screen.queryByTestId('feed-fallback')).toBeNull()
    expect(screen.getByTestId('trades-BTC').textContent).toContain('no prints yet')
  })
})
