import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asSymbol, type Symbol } from '../primitives'
import { setSymbolUniverse } from '../symbol-universe'
import {
  describeWindow,
  financialWindowSchema,
  isSymbolPinned,
  isTimeframePinned,
  resolveWindowContext,
  setWindowContextBinding,
  setWorkspaceContext,
  WINDOW_CONFIG_SCHEMAS,
  type FinancialWindow,
  type FinancialWindowType,
  type Workspace,
} from './index'
// Not re-exported from index.ts: the rule is enforced inside the reducer, so
// nothing outside this module needs it yet.
import { findTitleConflict } from './context'
import { T1, workspaceWith } from './test-support'

/**
 * What the venue lists while these cases run.
 *
 * `findTitleConflict` reads a shouted ticker only when the universe says the
 * venue has it, so a suite with no universe would be testing the cold-start
 * path under every other case's name. The individual cases that ARE about a
 * different universe install their own; `afterEach` puts this one back.
 */
const LISTED = ['BTC', 'ETH', 'SOL']

beforeEach(() => setSymbolUniverse(LISTED))
afterEach(() => setSymbolUniverse(null))

function resolved(workspace: Workspace, id: string): { symbol: string; timeframe: string } {
  const window = workspace.windows.find((w) => w.id === id)
  if (!window) throw new Error(`no window ${id}`)
  return resolveWindowContext(window, workspace)
}

describe('context binding — one chart pinned while the rest follow', () => {
  // Chart A and Funding follow the workspace; Chart B pins ETH.
  const base = workspaceWith(
    { type: 'chart' },
    { type: 'derivatives', config: { mode: 'funding' } },
    { type: 'chart', config: { symbol: 'ETH' } },
  )

  const chartA = 'win_1'
  const funding = 'win_2'
  const chartB = 'win_3'

  it('follows the workspace symbol until a window pins its own', () => {
    expect(base.context.symbol).toBe('BTC')
    expect(resolved(base, chartA).symbol).toBe('BTC')
    expect(resolved(base, funding).symbol).toBe('BTC')
    expect(resolved(base, chartB).symbol).toBe('ETH')
  })

  it('moves every following window when the workspace symbol changes, and only those', () => {
    const outcome = setWorkspaceContext(base, { symbol: asSymbol('SOL') }, { now: T1 })
    expect(outcome.result.ok).toBe(true)
    const next = outcome.workspace

    expect(resolved(next, chartA).symbol).toBe('SOL')
    expect(resolved(next, funding).symbol).toBe('SOL')
    expect(resolved(next, chartB).symbol).toBe('ETH')
  })

  it('does not touch any window when the workspace symbol changes', () => {
    // The whole point of the indirection: one field moves the desk.
    const next = setWorkspaceContext(base, { symbol: asSymbol('SOL') }, { now: T1 }).workspace
    expect(next.windows).toEqual(base.windows)
  })

  it('releases a pinned window back to the workspace', () => {
    const solWorkspace = setWorkspaceContext(base, { symbol: asSymbol('SOL') }, { now: T1 }).workspace
    const released = setWindowContextBinding(
      solWorkspace,
      { windowId: chartB, symbol: 'workspace' },
      { now: T1 },
    ).workspace

    expect(resolved(released, chartB).symbol).toBe('SOL')
    expect(isSymbolPinned(released.windows[2]!)).toBe(false)
  })

  it('pins a following window on request — "keep that chart fixed"', () => {
    const pinned = setWindowContextBinding(
      base,
      { windowId: chartA, symbol: asSymbol('BTC') },
      { now: T1 },
    ).workspace
    const switched = setWorkspaceContext(pinned, { symbol: asSymbol('SOL') }, { now: T1 }).workspace

    expect(resolved(switched, chartA).symbol).toBe('BTC')
    expect(resolved(switched, funding).symbol).toBe('SOL')
  })
})

describe('resolution precedence', () => {
  it('an explicit workspace binding beats a stale config symbol', () => {
    // The trap this guards: a chart created as BTC keeps config.symbol 'BTC'
    // forever. If config won, set_workspace_context would silently do nothing.
    const workspace = workspaceWith({
      type: 'chart',
      config: { symbol: 'BTC' },
      contextBinding: { symbol: 'workspace' },
    })
    const next = setWorkspaceContext(workspace, { symbol: asSymbol('SOL') }, { now: T1 }).workspace
    expect(resolved(next, 'win_1').symbol).toBe('SOL')
  })

  it('a pinned binding beats both config and workspace', () => {
    const workspace = workspaceWith({
      type: 'chart',
      config: { symbol: 'BTC' },
      contextBinding: { symbol: asSymbol('ETH') },
    })
    expect(resolved(workspace, 'win_1').symbol).toBe('ETH')
  })

  it('config symbol on creation is read as an implicit pin', () => {
    const workspace = workspaceWith({ type: 'chart', config: { symbol: 'ETH' } })
    expect(workspace.windows[0]!.contextBinding).toEqual({ symbol: 'ETH' })
    expect(isSymbolPinned(workspace.windows[0]!)).toBe(true)
  })

  it('no config symbol on creation means follow the workspace', () => {
    const workspace = workspaceWith({ type: 'chart' })
    expect(workspace.windows[0]!.contextBinding).toEqual({ symbol: 'workspace' })
    expect(isSymbolPinned(workspace.windows[0]!)).toBe(false)
  })
})

describe('timeframe resolves independently of symbol', () => {
  it('follows the workspace timeframe by default', () => {
    const workspace = workspaceWith({ type: 'chart' })
    expect(resolved(workspace, 'win_1').timeframe).toBe('15m')

    const next = setWorkspaceContext(workspace, { timeframe: '4h' }, { now: T1 }).workspace
    expect(resolved(next, 'win_1').timeframe).toBe('4h')
  })

  it('honours a config timeframe when no timeframe binding exists', () => {
    const workspace = workspaceWith({ type: 'chart', config: { timeframe: '1m' } })
    expect(resolved(workspace, 'win_1').timeframe).toBe('1m')
    expect(isTimeframePinned(workspace.windows[0]!)).toBe(false)
  })

  it('lets a window pin its timeframe while still following the symbol', () => {
    const workspace = workspaceWith({
      type: 'chart',
      contextBinding: { symbol: 'workspace', timeframe: '1d' },
    })
    const next = setWorkspaceContext(
      workspace,
      { symbol: asSymbol('SOL'), timeframe: '1m' },
      { now: T1 },
    ).workspace

    expect(resolved(next, 'win_1')).toEqual({ symbol: 'SOL', timeframe: '1d' })
    expect(isTimeframePinned(next.windows[0]!)).toBe(true)
  })

  it('non-chart windows resolve the workspace timeframe, never a config one', () => {
    const workspace = workspaceWith({ type: 'orderbook', config: { depth: 10 } })
    expect(resolved(workspace, 'win_1').timeframe).toBe('15m')
  })
})

describe('describeWindow', () => {
  const workspace = workspaceWith(
    { type: 'chart' },
    { type: 'derivatives', config: { mode: 'funding' } },
    { type: 'derivatives', config: { mode: 'open-interest' } },
    { type: 'orderbook' },
    { type: 'positions' },
    { type: 'trades' },
    { type: 'chart', title: 'Squeeze Watch' },
  )

  it('names windows from their resolved context so "the funding window" resolves', () => {
    const titles = workspace.windows.map((w) => describeWindow(w, resolveWindowContext(w, workspace)))
    expect(titles).toEqual([
      'BTC 15m Chart',
      'BTC Funding',
      'BTC Open Interest',
      'BTC Order Book',
      'Positions',
      'BTC Time & Sales',
      'Squeeze Watch',
    ])
  })

  it('re-titles a following window when the workspace symbol changes', () => {
    const next = setWorkspaceContext(workspace, { symbol: asSymbol('SOL') }, { now: T1 }).workspace
    const chart = next.windows[0]!
    expect(describeWindow(chart, resolveWindowContext(chart, next))).toBe('SOL 15m Chart')
  })
})

/* ------------------------------------------------------------ title honesty */

/**
 * Windows are built through `financialWindowSchema` rather than through the
 * reducer here, on purpose: the reducer now REFUSES the titles under test, so a
 * fixture that went through it could not produce the dishonest window this
 * function exists to recognise. The schema is still the real shape — nothing is
 * hand-cast.
 */
function titled(input: {
  type: FinancialWindowType
  title?: string
  config?: Record<string, unknown>
  binding?: 'workspace' | Symbol
}): FinancialWindow {
  return financialWindowSchema.parse({
    id: 'win_1',
    type: input.type,
    ...(input.title !== undefined ? { title: input.title } : {}),
    position: { x: 0, y: 0, w: 6, h: 6 },
    config: WINDOW_CONFIG_SCHEMAS[input.type].parse(input.config ?? {}),
    contextBinding: { symbol: input.binding ?? 'workspace' },
    createdBy: 'agent',
  })
}

function conflictTerm(window: FinancialWindow): string | undefined {
  return findTitleConflict(window)?.term
}

describe('findTitleConflict — a header may not lie about what it shows', () => {
  it('accepts a title naming the symbol the window is pinned to', () => {
    const window = titled({
      type: 'derivatives',
      title: 'BTC Funding',
      config: { symbol: 'BTC', mode: 'funding' },
      binding: asSymbol('BTC'),
    })
    expect(findTitleConflict(window)).toBeUndefined()
  })

  it('rejects a title naming a symbol the window is pinned AWAY from', () => {
    const window = titled({
      type: 'derivatives',
      title: 'ETH Funding',
      config: { symbol: 'BTC', mode: 'funding' },
      binding: asSymbol('BTC'),
    })
    expect(conflictTerm(window)).toBe('ETH')
    expect(findTitleConflict(window)?.message).toContain('pinned to BTC')
  })

  it('rejects ANY symbol on a window that follows the workspace', () => {
    // The half that is easy to miss: honest when written, a lie the moment the
    // desk moves, with no call in between to catch it.
    const window = titled({ type: 'derivatives', title: 'BTC Funding', config: { mode: 'funding' } })
    expect(conflictTerm(window)).toBe('BTC')
    expect(findTitleConflict(window)?.message).toContain('follows the workspace')
  })

  it('rejects the desk name "BTC vs ETH" on a window — a window holds one symbol', () => {
    const window = titled({
      type: 'chart',
      title: 'BTC vs ETH',
      config: { symbol: 'BTC' },
      binding: asSymbol('BTC'),
    })
    expect(conflictTerm(window)).toBe('ETH')
  })

  it('accepts a title with no symbol and no metric in it at all', () => {
    expect(findTitleConflict(titled({ type: 'chart', title: 'Squeeze watch' }))).toBeUndefined()
    expect(findTitleConflict(titled({ type: 'trades', title: 'Overnight risk' }))).toBeUndefined()
  })

  it('rejects a metric the window is not showing', () => {
    // The live defect, minus the symbol half.
    const window = titled({
      type: 'derivatives',
      title: 'BTC Funding',
      config: { symbol: 'BTC', mode: 'open-interest' },
      binding: asSymbol('BTC'),
    })
    expect(conflictTerm(window)).toBe('funding')
    expect(findTitleConflict(window)?.message).toContain('"open-interest" mode')
  })

  it('rejects a window kind the window is not', () => {
    const window = titled({
      type: 'trades',
      title: 'BTC Order Book',
      config: { symbol: 'BTC' },
      binding: asSymbol('BTC'),
    })
    expect(conflictTerm(window)).toBe('order book')
  })

  it('lets a summary derivatives window claim either metric, because it shows both', () => {
    // DerivativesBody renders funding unless mode is open-interest and OI unless
    // mode is funding, so summary shows the pair.
    const summary = { type: 'derivatives' as const, config: { symbol: 'ETH' }, binding: asSymbol('ETH') }
    expect(findTitleConflict(titled({ ...summary, title: 'ETH Funding' }))).toBeUndefined()
    expect(findTitleConflict(titled({ ...summary, title: 'ETH Open Interest' }))).toBeUndefined()
    expect(findTitleConflict(titled({ ...summary, title: 'ETH OI' }))).toBeUndefined()
  })

  it('lets market stats claim funding and OI, because it renders both beside the price', () => {
    const stats = titled({
      type: 'market-stats',
      title: 'SOL funding and OI',
      config: { symbol: 'SOL' },
      binding: asSymbol('SOL'),
    })
    expect(findTitleConflict(stats)).toBeUndefined()
  })

  it('rejects a funding-only window claiming open interest', () => {
    const window = titled({
      type: 'derivatives',
      title: 'BTC OI',
      config: { symbol: 'BTC', mode: 'funding' },
      binding: asSymbol('BTC'),
    })
    expect(conflictTerm(window)).toBe('oi')
  })
})

describe('findTitleConflict — matching', () => {
  const following = (title: string): string | undefined =>
    conflictTerm(titled({ type: 'chart', title }))

  it('reads a SHOUTED ticker, a long name in any case, and either glued to a quote asset', () => {
    // This used to be "case-insensitive" outright, and asserted `sol 15m` and
    // `ethusdt perp`. A ticker must now be shouted; see the case below for why,
    // and `symbolNamedIn` for the reasoning in full.
    expect(following('SOL 15m')).toBe('SOL')
    expect(following('BTCUSD')).toBe('BTC')
    expect(following('BTC-PERP')).toBe('BTC')
    expect(following('ETHUSDT perp')).toBe('ETH')

    // Long names stay case-insensitive: no English word is spelled `solana`.
    expect(following('Solana breakout')).toBe('SOL')
    expect(following('bitcoin')).toBe('BTC')
    expect(following('Ethereum morning')).toBe('ETH')
  })

  it('lets a lowercase ticker through, and that is the deliberate hole', () => {
    // The price of the rule above, stated rather than hidden. Once the venue
    // lists several hundred markets, ordinary English words ARE tickers —
    // nothing stops a RISK or a WATCH perp — and matching them lowercase would
    // refuse "Overnight risk" and "Squeeze watch", which the docblock on
    // `findTitleConflict` promises are always fine. Over-reaching costs more
    // than under-reaching here, so the check under-reaches.
    expect(following('sol 15m')).toBeUndefined()
    expect(following('ethusdt perp')).toBeUndefined()
  })

  it('keeps admitting the English words a wide universe turns into tickers', () => {
    setSymbolUniverse(['BTC', 'RISK', 'WATCH', 'NEW'])

    expect(following('Overnight risk')).toBeUndefined()
    expect(following('Squeeze watch')).toBeUndefined()
    // Shouted, and the venue lists it: that IS naming the market.
    expect(following('RISK')).toBe('RISK')
  })

  it('recognises a market by its ticker without a long name for it', () => {
    // There is no table of several hundred long names and there will not be
    // one. `HYPE` is recognised because the venue lists it.
    setSymbolUniverse(['BTC', 'HYPE', 'kPEPE'])

    expect(following('HYPE 4h')).toBe('HYPE')
    expect(following('KPEPE squeeze')).toBe('kPEPE')
  })

  it('does not claim a shouted word the venue does not list', () => {
    expect(following('EOD REVIEW')).toBeUndefined()
  })

  it('claims no ticker at all while the universe has not loaded', () => {
    // The cold start under-reaches rather than over-reaching, which is the
    // direction `findTitleConflict` says to err in: the permissive gate would
    // read `SOL funding and OI` as naming a market called OI and refuse a
    // header that is telling the truth.
    setSymbolUniverse(null)

    expect(following('ETH 15m')).toBeUndefined()
    // The long names are a closed table and need no universe.
    expect(following('Ethereum morning')).toBe('ETH')
  })

  it('matches on word boundaries, so an asset name inside a word is not one', () => {
    expect(following('Solid ground')).toBeUndefined()
    expect(following('Ethos')).toBeUndefined()
    expect(following('Absorption')).toBeUndefined()
  })

  it('does not find "OI" inside a word — the reason matching is not substring', () => {
    expect(findTitleConflict(titled({ type: 'chart', title: 'Coinbase flow' }))).toBeUndefined()
  })

  it('admits titles the closed vocabulary deliberately leaves out', () => {
    // Each of these would be a WRONGFUL refusal, and each is why the term that
    // would catch it is absent. A derivatives window really does draw a funding
    // chart; "summary" is an English word before it is a mode; a position book
    // is not an order book.
    const funding = titled({
      type: 'derivatives',
      title: 'Funding chart',
      config: { symbol: 'BTC', mode: 'funding' },
      binding: asSymbol('BTC'),
    })
    expect(findTitleConflict(funding)).toBeUndefined()

    const summaryWord = titled({
      type: 'derivatives',
      title: 'Funding summary',
      config: { symbol: 'BTC', mode: 'funding' },
      binding: asSymbol('BTC'),
    })
    expect(findTitleConflict(summaryWord)).toBeUndefined()

    const book = titled({ type: 'positions', title: 'Position book' })
    expect(findTitleConflict(book)).toBeUndefined()
  })

  it('ignores an absent or empty title', () => {
    expect(findTitleConflict(titled({ type: 'chart' }))).toBeUndefined()
    expect(findTitleConflict(titled({ type: 'chart', title: '' }))).toBeUndefined()
  })
})
