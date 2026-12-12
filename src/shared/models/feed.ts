// Feed keys and feed state — the vocabulary of the subscription registry, and
// the payload shapes that cross IPC on MARKET_SUBSCRIBE / MARKET_UPDATE.
//
// Shared rather than main-only because the renderer builds these keys and
// narrows on these unions. Nothing here imports from `main` or `renderer`.

import type { Millis, Symbol, Timeframe } from '../primitives'
import type { Candle, MarketSnapshot, OrderBook, Trade } from './market'
import type { AccountState } from './account'

/**
 * What a window can subscribe to. A discriminated union rather than
 * `{ symbol, kind, timeframe? }` so that a candles key without a timeframe, or
 * an account key with a symbol, cannot be constructed at all.
 */
export type FeedKey =
  | { kind: 'snapshot'; symbol: Symbol }
  | { kind: 'orderbook'; symbol: Symbol }
  | { kind: 'candles'; symbol: Symbol; timeframe: Timeframe }
  | { kind: 'trades'; symbol: Symbol }
  | { kind: 'account'; address: string }

export type FeedKind = FeedKey['kind']

/** Payload each kind carries. Indexed by kind so `FeedUpdate` narrows: a
 *  handler that checks `update.kind === 'candles'` gets `Candle[]`, not a
 *  union it has to re-check. */
export interface FeedPayloadMap {
  snapshot: MarketSnapshot
  orderbook: OrderBook
  candles: Candle[]
  trades: Trade[]
  account: AccountState
}

export type FeedPayload = FeedPayloadMap[FeedKind]

/** Serialized key. The registry's identity for dedupe, and the correlation id
 *  on every MARKET_UPDATE message. */
export type FeedKeyId = string

export function feedKeyId(key: FeedKey): FeedKeyId {
  switch (key.kind) {
    case 'candles':
      return `candles:${key.symbol}:${key.timeframe}`
    case 'account':
      return `account:${key.address}`
    default:
      return `${key.kind}:${key.symbol}`
  }
}

/** `loading` means no value yet; `live` means `data` is present and current;
 *  `error` means the upstream failed and `data`, if any, is the last good value
 *  — a window shows a stale price behind an error badge rather than blanking. */
export type FeedStatus = 'loading' | 'live' | 'error'

/**
 * Why a feed failed, at the granularity the UI can act on.
 *
 * This lives in shared rather than in the provider layer because it is the
 * renderer that needs it: `retryable` alone cannot tell "the whole venue is
 * unreachable" from "this one symbol does not exist", and those two want
 * different words on screen — the first is one statement about the desk, the
 * second is one line in one window. The provider layer's `ProviderErrorKind`
 * is now an alias of THIS type rather than a second copy of the union; two
 * declarations of a union that crosses the bridge is a drift that stays invisible
 * right until the day someone adds a fifth kind to one of them.
 */
export type FeedErrorKind = 'network' | 'upstream' | 'data' | 'not-found'

export interface FeedError {
  message: string
  /** What kind of failure, for callers that need to distinguish a dead venue
   *  from a dead symbol. Carried across the bridge because only the renderer
   *  can see every feed at once and draw the desk-wide conclusion. */
  kind: FeedErrorKind
  /** Whether the registry will keep retrying on its own. False for a bad
   *  symbol or malformed data, where retrying just repeats the failure. */
  retryable: boolean
}

/** One feed's state, as pushed to the renderer. Generic over kind so a
 *  subscriber to `candles` never has to widen to `FeedPayload`. */
export type FeedState<K extends FeedKind = FeedKind> = {
  [Kind in K]: {
    id: FeedKeyId
    key: Extract<FeedKey, { kind: Kind }>
    kind: Kind
    status: FeedStatus
    data: FeedPayloadMap[Kind] | null
    error: FeedError | null
    /** When `data` was last refreshed — not when this message was sent. Lets a
     *  window show "12s ago" and grey out a feed that has quietly gone stale. */
    ts: Millis
  }
}[K]
