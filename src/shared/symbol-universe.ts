// What the venue lists, cached per process.
//
// `primitives.ts` used to answer "is this a symbol" from a three-member tuple.
// It now answers only "is this shaped like a ticker"; the other half of the
// question — does the venue actually list it — is a fact about the world and
// lives here.
//
// Filled ONCE per process, from `MarketDataProvider.listSymbols()`:
//
//   main      `providers/service.ts` at boot, and again when the TTL lapses
//   renderer  `marketStore.ts`, from MARKET_FETCH {kind:'symbols'}
//
// No new IPC channel: the `symbols` fetch request already existed. This module
// holds a value and computes lookups over it; it fetches nothing itself, which
// is what keeps it importable from shared code in both processes.
//
// Three states, not two. `null` means never loaded and is NOT the same as an
// empty list — see `listedSymbol`, where the difference is the whole design.

import { isSymbol, type Symbol } from './primitives'

/** Venue order — busiest first. `listSymbols()` sorts by 24h notional volume,
 *  which is what makes "the common markets" derived rather than curated. */
let universe: readonly Symbol[] | null = null

/** Lowercased spelling to the venue's spelling. Rebuilt with the universe
 *  rather than computed per lookup: the palette calls `searchSymbols` on every
 *  keystroke over a list that can be several hundred long. */
let byLowercase: Map<string, Symbol> = new Map()

/**
 * Install the universe, or clear it back to "never loaded" with `null`.
 *
 * Every test drives the module through this rather than through a fetch, which
 * is why the reducer can consult it and stay deterministic.
 *
 * Malformed tickers are dropped rather than rejected: this is venue data, the
 * venue is free to list something whose name we cannot key a feed on, and one
 * unusable ticker must not cost us the other three hundred. Same reasoning as
 * `toSymbol` in the Hyperliquid normalizers.
 */
export function setSymbolUniverse(symbols: readonly string[] | null): void {
  if (symbols === null) {
    universe = null
    byLowercase = new Map()
    return
  }
  const kept: Symbol[] = []
  const index = new Map<string, Symbol>()
  for (const value of symbols) {
    if (!isSymbol(value)) continue
    const lower = value.toLowerCase()
    // First spelling wins, so a venue listing `Btc` after `BTC` cannot displace
    // the one already indexed — order is meaningful here (busiest first).
    if (index.has(lower)) continue
    index.set(lower, value)
    kept.push(value)
  }
  universe = kept
  byLowercase = index
}

/** The universe as the venue ordered it, or null when it has never loaded. */
export function symbolUniverse(): readonly Symbol[] | null {
  return universe
}

/**
 * The venue's spelling of what someone typed, or null.
 *
 * The ONE rule, used by the reducer, the grammar, the pickers and the palette,
 * so that "is this a market" has a single answer everywhere:
 *
 *   universe loaded   -> case-insensitive lookup; null when not listed
 *   universe null     -> the input if it is shaped like a ticker, else null
 *
 * The second line is the cold-start answer and it is deliberate. Refusing every
 * symbol because we could not reach the venue would make an offline app reject
 * its own saved desks — a worse failure than a window that cannot fill, and one
 * the venue-outage line already explains without help from here.
 */
export function listedSymbol(input: string): Symbol | null {
  if (!isSymbol(input)) return null
  if (universe === null) return input
  return byLowercase.get(input.toLowerCase()) ?? null
}

/**
 * The venue spelling of what someone typed, or null — and null while the
 * universe has not loaded.
 *
 * The STRICT twin of `listedSymbol`, and the difference between them is the
 * whole reason there are two.
 *
 *   `listedSymbol`  a GATE. Asked "may this through?", and while we cannot
 *                   know, the answer has to be yes, or an offline app refuses
 *                   its own saved desks.
 *   `knownMarket`   a PARSER. Asked "is this word a market?", and while we
 *                   cannot know, the answer has to be no, or every unrecognised
 *                   word a person types becomes a market on a cold start — and
 *                   the grammar's first rule is never to guess.
 */
export function knownMarket(input: string): Symbol | null {
  return universe === null ? null : listedSymbol(input)
}

/**
 * True when we KNOW this market is not listed — the universe loaded and does
 * not contain it.
 *
 * Distinct from `listedSymbol(x) === null`, which is also true for a malformed
 * string and for everything while the universe is null. This is the question a
 * window body asks before it degrades: only a confident "no" may replace a
 * feed with a placeholder.
 */
export function isKnownUnlisted(input: string): boolean {
  return universe !== null && listedSymbol(input) === null
}

/** The busiest markets, capped. The venue's order is the ranking. */
export function commonSymbols(limit: number): readonly Symbol[] {
  return (universe ?? []).slice(0, Math.max(0, limit))
}

/**
 * Markets matching a query, best first, capped.
 *
 * Three tiers and no fuzziness: exact, then prefix, then substring — all
 * case-insensitive. A trader typing `so` wants SOL at the top and is entitled
 * to find `WSOL` further down; nobody typing two letters wants a subsequence
 * match spraying half the venue at them. Within a tier the venue's order
 * (busiest first) breaks the tie, which is why this walks `universe` rather
 * than sorting a filtered copy.
 */
export function searchSymbols(query: string, limit: number): readonly Symbol[] {
  const all = universe ?? []
  const needle = query.trim().toLowerCase()
  if (needle === '') return all.slice(0, Math.max(0, limit))

  const exact: Symbol[] = []
  const prefix: Symbol[] = []
  const contains: Symbol[] = []
  for (const symbol of all) {
    const lower = symbol.toLowerCase()
    if (lower === needle) exact.push(symbol)
    else if (lower.startsWith(needle)) prefix.push(symbol)
    else if (lower.includes(needle)) contains.push(symbol)
  }
  return [...exact, ...prefix, ...contains].slice(0, Math.max(0, limit))
}
