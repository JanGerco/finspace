// Context binding — the behaviour that makes FinSpace a workspace rather
// than a page of widgets.
//
// A window either FOLLOWS the workspace or PINS its own value. "Switch
// everything to SOL except the BTC chart" works because the workspace symbol is
// one field, and pinned windows simply do not read it.

import { asSymbol, type Symbol, type Timeframe } from '../primitives'
import { knownMarket } from '../symbol-universe'
import type {
  FinancialWindow,
  ResolvedWindowContext,
  Workspace,
  WorkspaceContext,
} from './types'
import { WINDOW_TYPE_LABELS } from './types'

/**
 * Resolve what this window displays right now.
 *
 * Precedence, highest first:
 *
 *   1. `contextBinding.symbol` is a concrete symbol  -> that symbol (pinned)
 *   2. `contextBinding.symbol === 'workspace'`       -> workspace context
 *   3. no binding at all                             -> `config.symbol`, else
 *                                                       workspace context
 *
 * Rule 2 sitting above config is the subtle part and it is deliberate: a window
 * created as a BTC chart keeps `config.symbol: 'BTC'` forever, so if config beat
 * an explicit follow-binding, `set_workspace_context({symbol:'SOL'})` would
 * silently do nothing for that window. An explicit binding is a
 * statement about where the value comes from; it wins over the value itself.
 *
 * Timeframe resolves by the same three rules against `contextBinding.timeframe`.
 * They are independent: a chart may follow the workspace symbol while pinning 1m.
 *
 * Total by construction — `WorkspaceContext` carries schema defaults, so there is
 * no undefined to fall through to.
 */
export function resolveWindowContext(
  window: FinancialWindow,
  workspace: Workspace,
): ResolvedWindowContext {
  return {
    symbol: resolveSymbol(window, workspace.context),
    timeframe: resolveTimeframe(window, workspace.context),
  }
}

function resolveSymbol(window: FinancialWindow, context: WorkspaceContext): Symbol {
  const bound = window.contextBinding.symbol
  if (bound !== 'workspace') return bound
  return context.symbol
}

function resolveTimeframe(window: FinancialWindow, context: WorkspaceContext): Timeframe {
  const bound = window.contextBinding.timeframe
  if (bound !== undefined && bound !== 'workspace') return bound
  // Only charts carry a timeframe in config; for every other type this is a
  // no-op and the workspace value comes through.
  if (bound === undefined && window.type === 'chart' && window.config.timeframe !== undefined) {
    return window.config.timeframe
  }
  return context.timeframe
}

/** True when workspace symbol changes will not move this window. */
export function isSymbolPinned(window: FinancialWindow): boolean {
  return window.contextBinding.symbol !== 'workspace'
}

export function isTimeframePinned(window: FinancialWindow): boolean {
  const bound = window.contextBinding.timeframe
  return bound !== undefined && bound !== 'workspace'
}

/**
 * The binding a newly created window should get when the caller did not say.
 *
 * Supplying `config.symbol` without a binding is read as an implicit pin: "add
 * an ETH chart beside BTC" means an ETH chart, not a second window that jumps to
 * SOL the moment the workspace does. Saying nothing means follow.
 */
export function defaultContextBinding(configSymbol: Symbol | undefined): {
  symbol: 'workspace' | Symbol
} {
  return { symbol: configSymbol ?? 'workspace' }
}

/** Human-readable resolved title, used in window headers and in the trimmed
 *  agent state so "the funding window" has something to match against. */
export function describeWindow(
  window: FinancialWindow,
  resolved: ResolvedWindowContext,
): string {
  if (window.title !== undefined && window.title.length > 0) return window.title
  switch (window.type) {
    case 'chart':
      return `${resolved.symbol} ${resolved.timeframe} Chart`
    case 'market-stats':
      return `${resolved.symbol} Market Stats`
    case 'orderbook':
      return `${resolved.symbol} Order Book`
    case 'derivatives':
      return `${resolved.symbol} ${DERIVATIVES_LABELS[window.config.mode]}`
    case 'positions':
      return 'Positions'
    case 'trades':
      return `${resolved.symbol} Time & Sales`
  }
}

const DERIVATIVES_LABELS = {
  funding: 'Funding',
  'open-interest': 'Open Interest',
  summary: 'Derivatives',
} as const

/* --------------------------------------------------------- title honesty */

/**
 * A header may not lie about what is under it.
 *
 * `title` overrides the generated name above, so it is the one string on a
 * window that nothing else derives — which is exactly why it can disagree with
 * the data. A live run produced `{title: "ETH Funding", config: {symbol: "BTC",
 * mode: "open-interest"}}`: the wrong asset AND the wrong metric over real
 * market numbers, the same class of harm as an unlabelled synthetic price.
 *
 * Three rules, and the second is the one that is easy to miss:
 *
 *   1. A title may name a symbol only if the window is PINNED to that symbol.
 *   2. A title may name NO symbol at all while the window FOLLOWS the
 *      workspace. "BTC Funding" on a following window is honest when written
 *      and a lie the moment the desk moves to SOL — with no tool call in
 *      between, so no later check can catch it. Refusing it up front is the
 *      only cheap answer, and `describeWindow`'s generated name already tracks
 *      resolution correctly.
 *   3. A title may not name a metric or a window kind the window is not
 *      showing.
 *
 * A cross-symbol title has no legitimate use at WINDOW level. Since
 * `compare_symbol` a comparison is two windows, each bound to one symbol, and a
 * window resolves to exactly one symbol — so "BTC vs ETH" is a DESK name, which
 * is `rename_workspace` and a different field.
 *
 * The vocabulary is deliberately closed and small. Over-reaching costs more
 * than under-reaching here: a rule that bounced legitimate headers would be
 * technically correct and useless, and the system prompt still covers what this
 * does not. That is why bare "chart" is absent — a derivatives window in
 * funding mode really does draw one (`DerivativesBody`), so "Funding chart"
 * would be a wrongful refusal — and why "book", "depth" and "stats" are absent,
 * "position book" being the obvious casualty of the first.
 */
export interface TitleConflict {
  /** The offending title, verbatim, so the caller sees what it wrote. */
  title: string
  /** The symbol or phrase inside it that is not true of this window. */
  term: string
  /** One sentence: what is wrong, and what to do instead. */
  message: string
}

/**
 * The claims a title can make. Not window types — what the window PUTS ON
 * SCREEN, which is why `funding` and `open-interest` sit here beside the kinds:
 * they are the two metrics a header names most often, and the pair the live
 * defect got wrong.
 */
type TitleClaim =
  | 'funding'
  | 'open-interest'
  | 'orderbook'
  | 'positions'
  | 'trades'
  | 'market-stats'
  | 'derivatives'
  | 'chart'

/** A ticker glued to its quote asset is still that ticker: BTCUSD, ETHPERP.
 *  Matched by suffix rather than by prefix regex so `solid` and `ethos` do
 *  not. */
const QUOTE_SUFFIXES: readonly string[] = ['usd', 'usdt', 'usdc', 'perp', 'perps', 'usdperp']

/**
 * Words that are a market without being its ticker.
 *
 * This was `Record<Symbol, readonly string[]>`, and the comment on it said a
 * missing row would be a compile error — which was true and is not available
 * any more: there is no compile-time list of markets to be exhaustive over.
 *
 * So it is explicitly PARTIAL and explicitly best-effort. It covers the names a
 * header is likely to spell out for the assets anyone spells out; every other
 * market is recognised by its ticker, which is how tickers work. Nothing breaks
 * when a market is missing from here — the check under-reaches, which is the
 * direction this function's own doc says to err in.
 */
const SYMBOL_LONG_NAMES: Readonly<Record<string, Symbol>> = {
  bitcoin: asSymbol('BTC'),
  xbt: asSymbol('BTC'),
  ether: asSymbol('ETH'),
  ethereum: asSymbol('ETH'),
  solana: asSymbol('SOL'),
}

/** Phrase to claim. Written the way a header spells it and normalized once at
 *  load, so "time & sales" and "open-interest" need no second spelling. */
const CLAIM_TERMS: readonly (readonly [string, TitleClaim])[] = [
  ['funding', 'funding'],
  ['open interest', 'open-interest'],
  ['openinterest', 'open-interest'],
  ['oi', 'open-interest'],
  ['order book', 'orderbook'],
  ['orderbook', 'orderbook'],
  ['bids', 'orderbook'],
  ['asks', 'orderbook'],
  ['positions', 'positions'],
  ['time & sales', 'trades'],
  ['time and sales', 'trades'],
  ['trades', 'trades'],
  ['tape', 'trades'],
  ['market stats', 'market-stats'],
  ['market statistics', 'market-stats'],
  ['derivatives', 'derivatives'],
  ['candles', 'chart'],
  ['candlestick', 'chart'],
  ['candlesticks', 'chart'],
]

const CLAIM_LABELS: Record<TitleClaim, string> = {
  funding: 'the funding rate',
  'open-interest': 'open interest',
  orderbook: 'the order book',
  positions: 'the position book',
  trades: 'the trade tape',
  'market-stats': 'market stats',
  derivatives: 'derivatives',
  chart: 'a price chart',
}

/**
 * What this window actually puts on screen, read off the components rather than
 * off the type name.
 *
 * `market-stats` claims funding and open interest because `MarketStatsBody`
 * renders both beside the price; a `derivatives` window in `summary` mode
 * claims both because `DerivativesBody` shows each one unless the mode excludes
 * it. Deriving these from `mode !== …` rather than `mode === …` is what makes
 * "Funding" honest on a summary window and refused on an open-interest one —
 * the exact pair the live defect got wrong.
 */
function windowClaims(window: FinancialWindow): ReadonlySet<TitleClaim> {
  switch (window.type) {
    case 'chart':
      return new Set(['chart'])
    case 'market-stats':
      return new Set(['market-stats', 'funding', 'open-interest'])
    case 'orderbook':
      return new Set(['orderbook'])
    case 'positions':
      return new Set(['positions'])
    case 'trades':
      return new Set(['trades'])
    case 'derivatives': {
      const claims = new Set<TitleClaim>(['derivatives'])
      if (window.config.mode !== 'open-interest') claims.add('funding')
      if (window.config.mode !== 'funding') claims.add('open-interest')
      return claims
    }
  }
}

/**
 * The one check. Returns the conflict, or undefined when the header is honest.
 *
 * Pure and total on a single window: it reads the binding, the type and the
 * config, and deliberately NOT the workspace. A rule that read the RESOLVED
 * symbol would accept "BTC Funding" on a following window whenever the desk
 * happened to be on BTC, which is rule 2 inverted.
 */
export function findTitleConflict(window: FinancialWindow): TitleConflict | undefined {
  const title = window.title
  if (title === undefined || title.length === 0) return undefined

  const normalized = normalizeTitle(title)
  const bound = window.contextBinding.symbol

  const named = symbolNamedIn(title, bound)
  if (named !== null) {
    return {
      title,
      term: named,
      message:
        bound === 'workspace'
          ? `Title "${title}" names ${named}, but this window follows the workspace ` +
            `symbol and will show whatever the desk moves to next — the header would ` +
            `become wrong with no tool call in between. Pin the window to ${named}, or ` +
            `drop the asset from the title and let the generated header track it.`
          : `Title "${title}" names ${named}, but this window is pinned to ${bound}.`,
    }
  }

  const claims = windowClaims(window)
  for (const [term, claim] of NORMALIZED_CLAIM_TERMS) {
    if (claims.has(claim)) continue
    if (!normalized.includes(` ${term} `)) continue
    return {
      title,
      term,
      message:
        `Title "${title}" says "${term}", but this window does not show ` +
        `${CLAIM_LABELS[claim]} — ${describeContents(window)}.`,
    }
  }

  return undefined
}

/** What to tell the caller the window IS, once we have said what it is not. */
function describeContents(window: FinancialWindow): string {
  if (window.type === 'derivatives') {
    return `it is a derivatives window in "${window.config.mode}" mode`
  }
  return `it is a ${WINDOW_TYPE_LABELS[window.type]} window`
}

/**
 * Lowercase, punctuation to single spaces, one space of padding at each end.
 *
 * The padding is what turns a plain `includes` into a word-boundary match,
 * which is the whole reason "OI" does not fire inside "Coinbase" while "sol"
 * does inside "SOL/USD". Collapsing punctuation is what lets one table entry
 * cover "open interest", "open-interest" and "Open   Interest".
 */
function normalizeTitle(title: string): string {
  return ` ${title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
}

const NORMALIZED_CLAIM_TERMS: readonly (readonly [string, TitleClaim])[] = CLAIM_TERMS.map(
  ([term, claim]) => [normalizeTitle(term).trim(), claim] as const,
)

/**
 * The market a title names OTHER than the one it is bound to, or null.
 *
 * `bound` is passed in and skipped rather than compared afterwards, and the
 * difference is a real case: `BTC vs ETH` on a window pinned to BTC names two
 * markets, and a check that took the first and compared it would find BTC,
 * match the binding and pass a title that is a desk name on a window holding
 * one symbol.
 *
 * Reads the ORIGINAL title rather than the normalized one, because case is
 * evidence here and nowhere else in this file. Three forms count as naming a
 * market, and everything else does not:
 *
 *   1. an UPPER-CASE token the venue is KNOWN to list — `ETH`, `HYPE`, `KPEPE`
 *   2. a long name from the small table above — `Bitcoin`, `Ethereum`
 *   3. either of those glued to a quote asset — `BTCUSD`, `ETHPERP`
 *
 * Case is what a three-member universe never had to think about. Once the venue
 * lists several hundred markets, ordinary English words are tickers: there is
 * nothing stopping a `RISK` or a `WATCH` perp, and "Overnight risk" and "Squeeze
 * watch" are precisely the titles the docblock above promises are always fine.
 * Requiring the shout is what keeps that promise. It costs the all-lowercase
 * `eth funding`, which is a real hole and the deliberate direction to err in —
 * "over-reaching costs more than under-reaching here", and a wrongful refusal of
 * a legitimate header is over-reaching.
 *
 * Ticker resolution goes through `knownMarket` and not `listedSymbol`, so this
 * recognises what the venue is KNOWN to list rather than what a table here
 * remembers, and claims nothing at all while the universe has not loaded. The
 * permissive gate would pass every shouted token on a cold start, which reads
 * `SOL funding and OI` as naming a market called OI and refuses a header that
 * is telling the truth — over-reaching, in the one function whose whole rule is
 * not to. The long names need no universe: that table is closed, and no English
 * word is spelled `solana`.
 */
function symbolNamedIn(title: string, bound: Symbol | 'workspace'): Symbol | null {
  for (const raw of title.split(/[^A-Za-z0-9]+/)) {
    if (raw === '') continue

    const long = SYMBOL_LONG_NAMES[raw.toLowerCase()]
    if (long !== undefined && long !== bound) return long

    // A ticker has to be shouted. Once the venue lists several hundred markets,
    // ordinary English words are tickers, and `Overnight risk` must stay a
    // legal header on a venue that lists RISK.
    if (raw !== raw.toUpperCase()) continue
    for (const candidate of stripQuoteAsset(raw)) {
      const resolved = knownMarket(candidate)
      if (resolved !== null && resolved !== bound) return resolved
    }
  }
  return null
}

/** The token itself, then the token with a quote asset taken off the end.
 *  Suffix rather than a prefix regex so `solid` and `ethos` do not match. */
function stripQuoteAsset(token: string): string[] {
  const lower = token.toLowerCase()
  for (const suffix of QUOTE_SUFFIXES) {
    if (lower.length > suffix.length && lower.endsWith(suffix)) {
      return [token, token.slice(0, token.length - suffix.length)]
    }
  }
  return [token]
}
