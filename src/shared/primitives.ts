// Shared primitives — the small vocabulary every layer agrees on.
//
// This file is the ONE contract between the workspace protocol, the provider
// layer, and the UI. It is deliberately tiny: anything that belongs to only
// one of those layers lives in that layer, not here. Nothing in here may
// import from `main`, `renderer`, or any venue-specific module.

/**
 * A market, spelled the way the venue spells it.
 *
 * This used to be a three-member union and a closed one — `['BTC','ETH','SOL']`,
 * with a comment saying widening it was a deliberate act. Reading the venue's
 * live listing was that act. The set now comes from `MarketDataProvider.listSymbols()` at runtime, so
 * there is no tuple here to widen and no compile-time list of what exists.
 *
 * It is BRANDED rather than a bare `string` alias, and the brand is the only
 * static thing left saying a symbol is checked data. Under `type Symbol =
 * string`, `getQuote(windowId)` and `getQuote(address)` both compile, and this
 * file's promise to be "the ONE contract" between the layers would be a promise
 * that every parameter is a string. See `docs/design/symbol-universe.md`, section 1 for
 * what that costs and what it does not buy.
 *
 * What it does NOT buy: `asSymbol('NOTAMARKET')` returns a perfectly good
 * `Symbol`. The brand certifies SYNTAX. Whether the venue lists it is a fact
 * about the world at 14:02, and it lives in `symbol-universe.ts`.
 */
declare const SYMBOL_BRAND: unique symbol
export type Symbol = string & { readonly [SYMBOL_BRAND]: 'Symbol' }

/**
 * What a ticker may look like.
 *
 * Deliberately narrow, and the exclusions matter more than the inclusions. No
 * colon and no slash: `feedKeyId` builds `candles:${symbol}:${timeframe}`, so a
 * symbol carrying the separator would collide two feeds into one key the day
 * the venue listed the wrong ticker. Hyperliquid spot pairs (`PURR/USDC`,
 * `@107`) fail this on purpose — perps are the scope.
 *
 * Case is NOT normalized. Hyperliquid lists `kPEPE`, `kSHIB`, `kBONK`, where
 * the `k` means 1000x; upper-casing produces a ticker the exchange does not
 * have. Matching what a human typed against what the venue lists is a lookup,
 * not a transformation — see `listedSymbol` in `symbol-universe.ts`.
 */
export const SYMBOL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,23}$/

export function isSymbol(v: unknown): v is Symbol {
  return typeof v === 'string' && SYMBOL_PATTERN.test(v)
}

/**
 * Brand a string that is a symbol, or throw.
 *
 * The throwing front door, for the places where a malformed ticker is a
 * programming error rather than bad input: seed constants, fixtures, tests.
 * Everything handling values from outside — IPC, persistence, tool arguments,
 * anything a person typed — goes through `symbolSchema` or `isSymbol` instead
 * and gets a value back rather than an exception.
 */
export function asSymbol(value: string): Symbol {
  if (!isSymbol(value)) throw new TypeError(`not a symbol: ${JSON.stringify(value)}`)
  return value
}

/** The market a desk opens on when nothing says otherwise. One value rather
 *  than a list: it is the schema default for `WorkspaceContext.symbol`, and
 *  every other market now comes from the venue. */
export const DEFAULT_SYMBOL: Symbol = asSymbol('BTC')

/** Chart intervals. Ordered shortest → longest; UI pickers may rely on that
 *  order, so keep it sorted. */
export const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'] as const
export type Timeframe = (typeof TIMEFRAMES)[number]

export function isTimeframe(v: unknown): v is Timeframe {
  return typeof v === 'string' && (TIMEFRAMES as readonly string[]).includes(v)
}

/** Venues. Hyperliquid is the only implementation so far, but the type is
 *  a union from day one so that adding one is a compile error at every site
 *  that must handle it, rather than a silent string mismatch. */
export const VENUES = ['hyperliquid'] as const
export type Venue = (typeof VENUES)[number]

/** Position / order side. */
export type Side = 'long' | 'short'

/** Milliseconds since the Unix epoch. Every timestamp that crosses a layer
 *  boundary is this — never a Date, never seconds, never a string. Hyperliquid
 *  speaks ms already; other providers normalize INTO this. */
export type Millis = number

/** ISO-8601 string. Used only for human-facing / serialized metadata
 *  (workspace createdAt/updatedAt), never for market data. */
export type IsoDate = string
