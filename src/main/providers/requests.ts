// IPC request shapes for the market/account channels, and their validators.
//
// Everything arriving over IPC is parsed before it reaches a provider.
// The renderer is our own code, but a channel is still a boundary: a typo in a
// window config should surface as a rejected request, not as a malformed
// request sent to Hyperliquid.

import { z } from 'zod/v3'
import {
  SYMBOL_PATTERN,
  TIMEFRAMES,
  type Millis,
  type Symbol,
  type Timeframe,
} from '@shared/primitives'
import type { FeedKey } from '@shared/models/feed'
import { isValidAddress, normalizeAddress } from '@shared/models/account'

/**
 * Shape, not membership — the same rule `schemas.ts` follows and for a second
 * reason on top of it.
 *
 * This is the IPC boundary. Whether the venue lists a market is a question main
 * answers by ASKING the venue, and a feed for a market that turns out not to
 * exist already fails cleanly: the provider throws `not-found`, the registry
 * turns it into a per-key error, and the window says so. Refusing the request
 * here instead would need the universe cached on the request path and would
 * turn a window with a legible error into a window with no feed at all.
 *
 * `SYMBOL_PATTERN` is the load-bearing half: it forbids the colon, so a symbol
 * arriving over IPC cannot forge a `candles:X:1m` feed key.
 */
const symbolSchema = z
  .string()
  .regex(SYMBOL_PATTERN, 'not a market ticker')
  .transform((value) => value as Symbol)
const timeframeSchema = z.enum(TIMEFRAMES)

/** Validated at the boundary so `0xABC…` and `0xabc…` cannot become two cache
 *  keys for one wallet. */
const addressSchema = z
  .string()
  .refine(isValidAddress, 'expected a public wallet address (0x + 40 hex)')
  .transform(normalizeAddress)

export const feedKeySchema: z.ZodType<FeedKey, z.ZodTypeDef, unknown> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('snapshot'), symbol: symbolSchema }),
  z.object({ kind: z.literal('orderbook'), symbol: symbolSchema }),
  z.object({ kind: z.literal('candles'), symbol: symbolSchema, timeframe: timeframeSchema }),
  z.object({ kind: z.literal('trades'), symbol: symbolSchema }),
  z.object({ kind: z.literal('account'), address: addressSchema }),
])

/**
 * One-shot reads (MARKET_FETCH). Deliberately a separate union from `FeedKey`:
 * these are things a window wants once — a candle backfill, a funding series —
 * not things it subscribes to, and mixing them would put uncacheable requests
 * into the refcounted cache.
 */
export type MarketFetchRequest =
  | { kind: 'candles'; symbol: Symbol; timeframe: Timeframe; limit?: number; endTime?: Millis }
  | { kind: 'orderbook'; symbol: Symbol }
  | { kind: 'snapshot'; symbol: Symbol }
  | { kind: 'funding-history'; symbol: Symbol; lookbackMs?: Millis }
  | { kind: 'account'; address: string }
  | { kind: 'symbols' }

export const marketFetchRequestSchema: z.ZodType<MarketFetchRequest, z.ZodTypeDef, unknown> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('candles'),
    symbol: symbolSchema,
    timeframe: timeframeSchema,
    // Capped well under Hyperliquid's 5000-bar response limit; a window asking
    // for more has a bug, and truncation would hide it.
    limit: z.number().int().positive().max(2000).optional(),
    endTime: z.number().int().positive().optional(),
  }),
  z.object({ kind: z.literal('orderbook'), symbol: symbolSchema }),
  z.object({ kind: z.literal('snapshot'), symbol: symbolSchema }),
  z.object({
    kind: z.literal('funding-history'),
    symbol: symbolSchema,
    lookbackMs: z.number().int().positive().optional(),
  }),
  z.object({ kind: z.literal('account'), address: addressSchema }),
  z.object({ kind: z.literal('symbols') }),
])

/** Structured rejection for an invalid request — the same shape used on
 *  the agent side, so the renderer has one error contract to render. */
export interface RequestRejection {
  error: 'INVALID_REQUEST'
  detail: string
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; rejection: RequestRejection }

function parseWith<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, raw: unknown): Parsed<T> {
  const result = schema.safeParse(raw)
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, rejection: { error: 'INVALID_REQUEST', detail: result.error.message } }
}

export function parseFeedKey(raw: unknown): Parsed<FeedKey> {
  return parseWith(feedKeySchema, raw)
}

export function parseMarketFetchRequest(raw: unknown): Parsed<MarketFetchRequest> {
  return parseWith(marketFetchRequestSchema, raw)
}
