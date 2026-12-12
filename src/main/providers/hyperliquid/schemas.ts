// Zod schemas for Hyperliquid's raw wire format.
//
// This file and `normalizers.ts` are the ONLY two places in FinSpace allowed to
// know these field names. Everything arriving from the exchange is untrusted,
// so it is parsed — not cast — before it reaches any other module.
//
// Shapes here were verified against live responses from api.hyperliquid.xyz on
// 2026-08-23 and recorded in `__fixtures__/`. Every object is `.passthrough()`:
// Hyperliquid adds fields without warning, and a strict schema would turn a
// harmless addition into a dead workspace.

import { z } from 'zod/v3'

/** Hyperliquid encodes every number as a decimal string. Parsing here is what
 *  lets the rest of the app assume `number` everywhere. */
export const numeric = z.union([z.string(), z.number()]).transform((v, ctx) => {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `not a finite number: ${String(v)}` })
    return z.NEVER
  }
  return n
})

/** Fields Hyperliquid genuinely omits or nulls — a cross position's
 *  `liquidationPx`, for instance. Null is meaningful; do not coerce it to 0. */
export const nullableNumeric = z
  .union([z.string(), z.number(), z.null(), z.undefined()])
  .transform((v) => {
    if (v === null || v === undefined) return null
    const n = typeof v === 'number' ? v : Number(v)
    return Number.isFinite(n) ? n : null
  })

/* ───────────────────────────────────────────────────────────── metadata ── */

export const assetMetaSchema = z
  .object({
    name: z.string(),
    szDecimals: z.number(),
    maxLeverage: z.number().optional(),
    isDelisted: z.boolean().optional(),
  })
  .passthrough()

export const metaSchema = z.object({ universe: z.array(assetMetaSchema) }).passthrough()

/** Per-asset market context: prices, funding, open interest, 24h volume.
 *  `midPx` is absent when the book is one-sided, hence nullable. */
export const assetCtxSchema = z
  .object({
    funding: numeric,
    openInterest: numeric,
    prevDayPx: numeric,
    dayNtlVlm: numeric,
    dayBaseVlm: nullableNumeric,
    premium: nullableNumeric,
    oraclePx: numeric,
    markPx: numeric,
    midPx: nullableNumeric,
  })
  .passthrough()

/** `metaAndAssetCtxs` returns two PARALLEL arrays — `universe[i]` describes
 *  `ctxs[i]`. The pairing is positional and undocumented as such; getting it
 *  wrong silently shows ETH's funding under BTC. */
export const metaAndAssetCtxsSchema = z.tuple([metaSchema, z.array(assetCtxSchema)])

export const allMidsSchema = z.record(z.string(), numeric)

/* ────────────────────────────────────────────────────────────── candles ── */

export const candleSchema = z
  .object({
    /** Bar OPEN time, ms. */
    t: z.number(),
    /** Bar close time, ms. */
    T: z.number(),
    s: z.string(),
    i: z.string(),
    o: numeric,
    c: numeric,
    h: numeric,
    l: numeric,
    /** Base-currency volume. */
    v: numeric,
    n: z.number().optional(),
  })
  .passthrough()

export const candleSnapshotSchema = z.array(candleSchema)

/* ─────────────────────────────────────────────────────────── order book ── */

export const bookLevelSchema = z
  .object({ px: numeric, sz: numeric, n: z.number().optional() })
  .passthrough()

export const l2BookSchema = z
  .object({
    coin: z.string(),
    time: z.number().optional(),
    /** Exactly two sides, in order: [bids, asks]. */
    levels: z.tuple([z.array(bookLevelSchema), z.array(bookLevelSchema)]),
  })
  .passthrough()

/* ────────────────────────────────────────────────────────────── account ── */

export const leverageSchema = z.object({ type: z.string(), value: numeric }).passthrough()

export const positionSchema = z
  .object({
    coin: z.string(),
    /** SIGNED size — negative means short. The only place direction is a sign. */
    szi: numeric,
    entryPx: nullableNumeric,
    positionValue: numeric,
    unrealizedPnl: numeric,
    returnOnEquity: numeric,
    leverage: leverageSchema,
    liquidationPx: nullableNumeric,
    marginUsed: numeric,
    maxLeverage: z.number().optional(),
  })
  .passthrough()

export const assetPositionSchema = z.object({ position: positionSchema }).passthrough()

export const marginSummarySchema = z
  .object({
    accountValue: numeric,
    totalNtlPos: numeric,
    totalRawUsd: numeric,
    totalMarginUsed: numeric,
  })
  .passthrough()

export const clearinghouseStateSchema = z
  .object({
    marginSummary: marginSummarySchema,
    crossMarginSummary: marginSummarySchema.optional(),
    crossMaintenanceMarginUsed: nullableNumeric,
    withdrawable: nullableNumeric,
    assetPositions: z.array(assetPositionSchema),
    time: z.number().optional(),
  })
  .passthrough()

/* ─────────────────────────────────────────────────────── funding history ── */

export const fundingHistoryEntrySchema = z
  .object({ coin: z.string(), fundingRate: numeric, premium: nullableNumeric, time: z.number() })
  .passthrough()

export const fundingHistorySchema = z.array(fundingHistoryEntrySchema)

/* ──────────────────────────────────────────────────────────── websocket ── */

export const wsEnvelopeSchema = z
  .object({ channel: z.string(), data: z.unknown() })
  .passthrough()

export const wsActiveAssetCtxSchema = z.object({ coin: z.string(), ctx: assetCtxSchema }).passthrough()

/** The `candle` channel pushes ONE bar object, despite the docs typing it as an
 *  array — verified live. `wsCandlePayloadSchema` accepts either. */
export const wsCandlePayloadSchema = z.union([candleSchema, z.array(candleSchema)])

/** Trades arrive batched. `side` is "B" (buy aggressor) or "A" (sell). */
export const wsTradeSchema = z
  .object({
    coin: z.string(),
    px: numeric,
    sz: numeric,
    side: z.string(),
    time: z.number(),
    tid: z.number().optional(),
    hash: z.string().optional(),
  })
  .passthrough()

export const wsTradesSchema = z.array(wsTradeSchema)

/** `allMids` over WS wraps the record; over REST it is the bare record. */
export const wsAllMidsSchema = z.object({ mids: allMidsSchema }).passthrough()

export type RawAssetCtx = z.infer<typeof assetCtxSchema>
export type RawAssetMeta = z.infer<typeof assetMetaSchema>
export type RawCandle = z.infer<typeof candleSchema>
export type RawL2Book = z.infer<typeof l2BookSchema>
export type RawClearinghouseState = z.infer<typeof clearinghouseStateSchema>
export type RawFundingHistoryEntry = z.infer<typeof fundingHistoryEntrySchema>
export type RawTrade = z.infer<typeof wsTradeSchema>
