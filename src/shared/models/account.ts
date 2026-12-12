// Normalized account models.
//
// FinSpace is read-only: an address is a public identifier we look up,
// never a credential. There is deliberately no field here for a key, a signature
// or an order — the shape itself refuses to carry one.

import type { Millis, Side, Symbol, Venue } from '../primitives'

/** How margin is shared. Cross draws on the whole account, isolated on a
 *  per-position bucket — which is why a cross position often has no
 *  liquidation price of its own. */
export type MarginMode = 'cross' | 'isolated'

export interface Position {
  symbol: Symbol
  venue: Venue
  side: Side
  /** Absolute base-unit size. Direction lives in `side`, never in the sign, so
   *  a window can format size without special-casing shorts. */
  size: number
  /** Null only if the venue reports a size but no entry — malformed, but not
   *  worth dropping the row over. Windows render "—". */
  entryPrice: number | null
  /** Derived from notional / size where the venue does not send a mark on the
   *  position itself, so it is always the mark that `unrealizedPnl` used. */
  markPrice: number
  notionalUsd: number
  unrealizedPnl: number
  /** Return on the margin committed to this position, fractional. */
  returnOnEquity: number
  leverage: number
  marginMode: MarginMode
  /** Null when the venue publishes none — a cross position with ample account
   *  equity genuinely has no liquidation price, and 0 would read as imminent. */
  liquidationPrice: number | null
  marginUsed: number
  maxLeverage: number
}

export interface AccountSummary {
  address: string
  venue: Venue
  accountValue: number
  totalNotionalPosition: number
  totalMarginUsed: number
  maintenanceMarginUsed: number
  withdrawable: number
  ts: Millis
}

/** Summary and positions always travel together: one upstream call produces
 *  both, and showing one refreshed against the other stale is a bug. */
export interface AccountState {
  summary: AccountSummary
  positions: Position[]
}

/** EVM address shape: `0x` plus 40 hex digits, case-insensitive.
 *  Checksum validation is deliberately not enforced — users paste lowercase
 *  addresses from block explorers constantly and rejecting those is hostile. */
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

export function isValidAddress(value: string): boolean {
  return ADDRESS_RE.test(value.trim())
}

/** Lowercased, so the same wallet typed two ways is one cache key. */
export function normalizeAddress(value: string): string {
  return value.trim().toLowerCase()
}

/** `0x1234…cdef` for display. Returns short inputs unchanged rather than
 *  producing an ellipsis longer than the original. */
export function shortenAddress(value: string): string {
  return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value
}
