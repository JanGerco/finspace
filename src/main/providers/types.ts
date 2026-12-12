// The generic FinSpace provider interface.
//
// Hyperliquid is one implementation. Everything above this line — the
// subscription registry, IPC, windows, the agent — is written against these
// interfaces only, so adding a venue means adding a folder beside
// `hyperliquid/` rather than touching a single window component.
//
// Main-process only: no DOM, no React, no import from `src/renderer`.

import type { Millis, Symbol, Timeframe, Venue } from '@shared/primitives'
import type {
  Candle,
  CandleOptions,
  FundingData,
  FundingHistoryPoint,
  MarketSnapshot,
  OpenInterestData,
  OrderBook,
  Quote,
  Subscription,
  Trade,
} from '@shared/models/market'
import type { AccountState, AccountSummary, Position } from '@shared/models/account'
import type { FeedErrorKind } from '@shared/models/feed'

export interface MarketDataProvider {
  readonly venue: Venue

  getQuote(symbol: Symbol): Promise<Quote>
  getCandles(symbol: Symbol, timeframe: Timeframe, options?: CandleOptions): Promise<Candle[]>
  getFunding(symbol: Symbol): Promise<FundingData>
  getOpenInterest(symbol: Symbol): Promise<OpenInterestData>
  getOrderBook(symbol: Symbol): Promise<OrderBook>

  /** Quote + funding + OI in one upstream call. Every venue we care about
   *  publishes them together, so fetching them separately is three times the
   *  traffic for the same bytes. */
  getMarketSnapshot(symbol: Symbol): Promise<MarketSnapshot>

  /** Realized funding, oldest first. Empty when the venue keeps no history —
   *  callers must render "no history" rather than assume a series exists. */
  getFundingHistory(symbol: Symbol, lookbackMs?: Millis): Promise<FundingHistoryPoint[]>

  /**
   * Every market this venue lists, BUSIEST FIRST.
   *
   * The source of truth for what a symbol is. It used to filter a
   * three-member constant and could only ever return a subset of it; it now
   * returns the venue's whole universe, and `symbol-universe.ts` caches what it
   * says. Nothing else in the app knows what markets exist.
   *
   * The ORDER is part of the contract, not an implementation detail: descending
   * 24h notional volume. It is what makes "the common markets" — the palette's
   * default rows, the digit hotkeys, the agent's `list_symbols` answer — a
   * derived fact rather than a list somebody maintains by hand. A venue with no
   * volume figure may return any stable order and should say so.
   */
  listSymbols(): Promise<Symbol[]>

  subscribeMarketSnapshot(symbol: Symbol, cb: (snapshot: MarketSnapshot) => void): Subscription
  subscribeOrderBook(symbol: Symbol, cb: (book: OrderBook) => void): Subscription
  /** Fires on every update to the *current, still-open* bar, not only on close;
   *  a chart replaces the last bar by `time`. */
  subscribeCandles(symbol: Symbol, timeframe: Timeframe, cb: (candle: Candle) => void): Subscription
  subscribeTrades?(symbol: Symbol, cb: (trades: Trade[]) => void): Subscription
}

export interface AccountProvider {
  readonly venue: Venue

  getAccountSummary(address: string): Promise<AccountSummary>
  getPositions(address: string): Promise<Position[]>
  /** Both of the above from one upstream call — the common case, and the only
   *  way to guarantee summary and positions describe the same instant. */
  getAccountState(address: string): Promise<AccountState>
}

/** Why a provider call failed, at the granularity a window can act on:
 *  `network` and `upstream` offer retry, `data` and `not-found` do not.
 *
 *  An ALIAS of the shared union, not a second copy of it. The same four words
 *  now travel to the renderer on `FeedError.kind`, and a union declared twice
 *  is one that eventually disagrees with itself. */
export type ProviderErrorKind = FeedErrorKind

/** Providers throw only this. The registry catches it and turns it into a
 *  per-key error state, so one dead feed cannot take down the workspace. */
export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'ProviderError'
  }

  /** True when retrying could plausibly succeed. Malformed data will not fix
   *  itself on a retry; a socket reset might. */
  get retryable(): boolean {
    return this.kind === 'network' || this.kind === 'upstream'
  }
}

/* ── Describing a failure ────────────────────────────────────────────────
   `cause.message` is not the reason. In Node/undici a failed fetch throws
   `TypeError: fetch failed` — that string is the whole message, and the thing
   the user needs ("getaddrinfo ENOTFOUND api.hyperliquid.xyz") is one or two
   `cause` hops further down. Reading only the top frame is how six windows came
   to render "fetch failed" during an outage: six copies of a sentence that
   never says the network is down.

   So the chain gets walked. Everything below is written to be TOTAL, because it
   runs on the failure path of every provider call and a describer that throws
   turns a legible outage into an unhandled rejection: a cyclic chain, a null
   cause, a cause that is not an Error, a `code` that is an accessor which
   throws — none of those may escape.                                        */

/** Cause hops walked. undici is two frames (`fetch failed` → the OS error) and
 *  three with an AggregateError in the middle; five is generous. The bound is
 *  not about undici, it is about a library that builds a chain in a loop. */
const MAX_CAUSE_DEPTH = 5

/** Frames kept in the detail. Past four this stops being a sentence and starts
 *  being a stack trace, and a window body is ~200px wide. */
const MAX_CAUSE_FRAMES = 4

/** Per-frame cap. A schema error or an HTML error page arriving where JSON was
 *  expected can carry kilobytes, and none of it belongs in a window. */
const MAX_FRAME_CHARS = 160

/** Reading a property off an arbitrary thrown object may itself throw. */
function readProp(source: object, key: string): unknown {
  try {
    return (source as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

/** `String(x)` throws for an object whose `toString` throws — and a thrown
 *  value is by definition something that went wrong.
 *
 *  Absent is '' rather than "undefined": every read here goes through `readProp`
 *  on an object that may not have the property at all, and `String(undefined)`
 *  is the string `undefined`, which is how "fetch failed (undefined)" reached a
 *  window body once. */
function safeText(value: unknown): string {
  try {
    if (value === null || value === undefined) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    const text = String(value)
    return text === '[object Object]' ? '' : text
  } catch {
    return ''
  }
}

function clamp(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > MAX_FRAME_CHARS ? `${flat.slice(0, MAX_FRAME_CHARS - 1)}…` : flat
}

/**
 * A human-readable description of a thrown value and everything under it.
 *
 * Frames are joined with an em dash, outermost first, so the shape of the
 * failure survives: `fetch failed — getaddrinfo ENOTFOUND api.hyperliquid.xyz`.
 * Outermost first rather than innermost because the outer frame is the one that
 * says WHICH operation died, and a reader who only reads the first clause is
 * still better off than they were with "fetch failed" alone.
 *
 * Exported for its own test, and because it is the only interesting logic in
 * this file.
 */
export function describeCause(cause: unknown): string {
  const frames: string[] = []
  const seen = new Set<unknown>()

  const push = (text: string): void => {
    const frame = clamp(text)
    // Duplicates are the norm, not the exception: an AggregateError from a
    // dual-stack lookup holds the same "ENOTFOUND host" twice, once for A and
    // once for AAAA, and saying it twice is not twice the information.
    if (frame !== '' && !frames.includes(frame)) frames.push(frame)
  }

  const visit = (value: unknown, depth: number): void => {
    if (value === null || value === undefined) return
    if (depth > MAX_CAUSE_DEPTH || frames.length >= MAX_CAUSE_FRAMES) return
    // A chain can be a cycle — `a.cause = b; b.cause = a` is unusual but a
    // wrapper that re-wraps its own cause on retry makes one by accident. The
    // depth bound alone would already stop it; this makes the walk terminate
    // for the right reason and keeps the frames from repeating.
    if (typeof value === 'object' || typeof value === 'function') {
      if (seen.has(value)) return
      seen.add(value)
    }

    if (!(value instanceof Error)) {
      push(safeText(value))
      return
    }

    const message = safeText(readProp(value, 'message'))
    const code = safeText(readProp(value, 'code'))
    // The code is appended only when the message does not already carry it.
    // `getaddrinfo ENOTFOUND host` needs no help; `Connect Timeout Error`
    // is useless without `UND_ERR_CONNECT_TIMEOUT` beside it.
    push(code !== '' && !message.includes(code) ? `${message} (${code})`.trim() : message)

    // An AggregateError is detected by its `errors` array rather than by
    // `instanceof`: undici's aggregate may come from another realm, and this
    // also catches the libraries that copy the shape without the class.
    const aggregated = readProp(value, 'errors')
    if (Array.isArray(aggregated)) {
      for (const inner of aggregated) visit(inner, depth + 1)
    }

    visit(readProp(value, 'cause'), depth + 1)
  }

  visit(cause, 0)
  // Something was thrown, so a caller always gets a sentence. "unknown error"
  // is reached only when every frame was empty or unreadable — rare, and still
  // better than an empty string arriving in a window where a reason should be.
  return frames.length === 0 ? 'unknown error' : frames.join(' — ')
}

/** Anything unexpected becomes a ProviderError so callers have one catch shape.
 *
 *  The original `cause` stays attached: the log wants the stack, and only the
 *  MESSAGE is flattened for display. */
export function toProviderError(kind: ProviderErrorKind, context: string, cause: unknown): ProviderError {
  return new ProviderError(kind, `${context}: ${describeCause(cause)}`, { cause })
}
