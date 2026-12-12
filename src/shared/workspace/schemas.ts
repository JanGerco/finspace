// The workspace protocol, defined once as zod schemas.
//
// The declarative workspace format is an important internal protocol.
// These schemas ARE that protocol. They do three jobs from one definition:
//   1. validate agent tool arguments before they touch state,
//   2. validate persisted JSON on load,
//   3. generate the JSON Schema handed to the model (see tools.ts).
// The TypeScript types are derived from them with z.infer (types.ts), never
// written by hand — two declarations of the same shape drift, and drift here is
// the bug class where the model's schema says one thing and the reducer another.
//
// zod/v4, not the package root: zod 3.25.x still resolves the root to v3, and v4
// is the version that ships `z.toJSONSchema`.

import { z } from 'zod/v4'
import { DEFAULT_SYMBOL, SYMBOL_PATTERN, TIMEFRAMES, VENUES, type Symbol } from '../primitives'

/* ------------------------------------------------------------- primitives */

/**
 * A market, validated by SHAPE and not by membership.
 *
 * It was `z.enum(SYMBOLS)` and it cannot be any more: this schema generates the
 * JSON Schema the model reads (see tools.ts), and enumerating the venue's whole
 * listing there is not viable. It also parses persisted desks, and a desk saved
 * on a market the venue has since delisted must LOAD — an enum against the
 * current universe would fail the whole file for one window, which is exactly
 * what `docs/design/symbol-universe.md`, section 4 refuses.
 *
 * So membership is checked elsewhere, deliberately and in one place:
 * `listedSymbol` in `shared/symbol-universe.ts`, called by the reducer at the
 * front door. This schema's job is to keep a window id, an address or an empty
 * string out of a symbol field, and to brand what survives.
 */
export const symbolSchema = z
  .string()
  .regex(SYMBOL_PATTERN, 'not a market ticker')
  .transform((value) => value as Symbol)
export const timeframeSchema = z.enum(TIMEFRAMES)
export const venueSchema = z.enum(VENUES)

export const windowIdSchema = z.string().min(1).max(64)

/* ------------------------------------------------------------ grid bounds */

/** 12 columns, matching react-grid-layout's default and the layout patterns. */
export const GRID_COLS = 12
/** Rows a full-height window occupies. Layout patterns are expressed against
 *  this constant so "full screen" is one number, not a magic 20 in six places. */
export const GRID_VIEWPORT_ROWS = 20
/** Generous ceiling; exists so a bad `y` is a clean error rather than a window
 *  parked ten thousand rows below the fold. */
export const GRID_MAX_ROWS = 200

/* ----------------------------------------------------------- window types */

export const FINANCIAL_WINDOW_TYPES = [
  'chart',
  'market-stats',
  'positions',
  'orderbook',
  'derivatives',
  'trades',
] as const

/** Closed union — the agent must not invent arbitrary window types. */
export const financialWindowTypeSchema = z.enum(FINANCIAL_WINDOW_TYPES)

export const derivativesModeSchema = z.enum(['funding', 'open-interest', 'summary'])

/* ---------------------------------------------------------------- configs */
//
// Per-type config, as a real schema rather than Record<string, unknown>. A
// bare Record is a sketch; a typed shape is what stops the model emitting
// `{ depth: 20 }` at a chart. Fields carrying `.default()` are optional on
// INPUT (the agent may omit them) and required on OUTPUT (readers never branch
// on undefined) — which is why the patch schemas are spelled out separately
// below: a patch must not resurrect a default and clobber a real value.

const depthField = z.number().int().min(1).max(100)

export const chartConfigSchema = z.strictObject({
  symbol: symbolSchema.optional(),
  timeframe: timeframeSchema.optional(),
})

export const marketStatsConfigSchema = z.strictObject({
  symbol: symbolSchema.optional(),
})

export const orderbookConfigSchema = z.strictObject({
  symbol: symbolSchema.optional(),
  depth: depthField.default(20),
})

export const derivativesConfigSchema = z.strictObject({
  symbol: symbolSchema.optional(),
  mode: derivativesModeSchema.default('summary'),
})

export const positionsConfigSchema = z.strictObject({
  /** Narrow the position table to the resolved symbol instead of the whole book. */
  followsWorkspaceSymbol: z.boolean().default(true),
})

export const tradesConfigSchema = z.strictObject({
  symbol: symbolSchema.optional(),
  /** Rows of tape kept on screen. The registry trims the underlying feed at
   *  200, so asking for more than that shows every trade it holds and no more —
   *  which is the honest ceiling rather than a promise of unbounded history. */
  limit: z.number().int().min(5).max(200).default(50),
})

/** Every field optional and no defaults: the shape of a `configure_window` patch. */
export const chartConfigPatchSchema = chartConfigSchema
export const marketStatsConfigPatchSchema = marketStatsConfigSchema
export const orderbookConfigPatchSchema = z.strictObject({
  symbol: symbolSchema.optional(),
  depth: depthField.optional(),
})
export const derivativesConfigPatchSchema = z.strictObject({
  symbol: symbolSchema.optional(),
  mode: derivativesModeSchema.optional(),
})
export const positionsConfigPatchSchema = z.strictObject({
  followsWorkspaceSymbol: z.boolean().optional(),
})
export const tradesConfigPatchSchema = z.strictObject({
  symbol: symbolSchema.optional(),
  limit: z.number().int().min(5).max(200).optional(),
})

/** Keyed by window type. `satisfies` makes a missing row a compile error the
 *  moment someone adds a member to FINANCIAL_WINDOW_TYPES. */
export const WINDOW_CONFIG_SCHEMAS = {
  chart: chartConfigSchema,
  'market-stats': marketStatsConfigSchema,
  positions: positionsConfigSchema,
  orderbook: orderbookConfigSchema,
  derivatives: derivativesConfigSchema,
  trades: tradesConfigSchema,
} as const satisfies Record<(typeof FINANCIAL_WINDOW_TYPES)[number], z.ZodType>

export const WINDOW_CONFIG_PATCH_SCHEMAS = {
  chart: chartConfigPatchSchema,
  'market-stats': marketStatsConfigPatchSchema,
  positions: positionsConfigPatchSchema,
  orderbook: orderbookConfigPatchSchema,
  derivatives: derivativesConfigPatchSchema,
  trades: tradesConfigPatchSchema,
} as const satisfies Record<(typeof FINANCIAL_WINDOW_TYPES)[number], z.ZodType>

/**
 * The window types that can be put on a *second* asset: the ones whose config
 * carries a `symbol`.
 *
 * `positions` is the one exclusion and it is not an oversight. A positions
 * window shows the account's whole book, so there is no such thing as "an ETH
 * positions window" — its config has no `symbol` at all, which means creating
 * one for a comparison would produce a window with nothing to pin it to. It
 * would come back bound to the workspace, i.e. an unpinned newcomer, which is
 * exactly the desk shape `compare_symbol` exists to make impossible.
 *
 * Spelled out rather than derived from `WINDOW_CONFIG_SCHEMAS` because a
 * `.filter()` over the tuple erases the literal types `z.enum` needs. A test in
 * tools.test.ts parses `{symbol}` against every config schema and asserts the
 * survivors are exactly this list, so it cannot drift from the configs.
 */
export const SYMBOL_SCOPED_WINDOW_TYPES = [
  'chart',
  'market-stats',
  'orderbook',
  'derivatives',
  'trades',
] as const satisfies readonly (typeof FINANCIAL_WINDOW_TYPES)[number][]

export const symbolScopedWindowTypeSchema = z.enum(SYMBOL_SCOPED_WINDOW_TYPES)

/** True when this type's config carries a symbol, so a window of it can be
 *  pinned to one asset. See SYMBOL_SCOPED_WINDOW_TYPES for why positions is not. */
export function isSymbolScopedWindowType(
  type: (typeof FINANCIAL_WINDOW_TYPES)[number],
): type is (typeof SYMBOL_SCOPED_WINDOW_TYPES)[number] {
  return (SYMBOL_SCOPED_WINDOW_TYPES as readonly string[]).includes(type)
}

/* --------------------------------------------------------------- geometry */

export const windowPositionSchema = z.strictObject({
  x: z.number().int().min(0).max(GRID_COLS - 1),
  y: z.number().int().min(0).max(GRID_MAX_ROWS),
  w: z.number().int().min(1).max(GRID_COLS),
  h: z.number().int().min(1).max(GRID_VIEWPORT_ROWS * 2),
})

/* -------------------------------------------------------- context binding */

/**
 * `'workspace'` means follow; a concrete symbol means pin. This union is the
 * mechanism behind "switch everything to SOL except the BTC chart" — see
 * context.ts for the resolution order, which is the part that actually matters.
 */
export const windowContextBindingSchema = z.strictObject({
  symbol: z.union([z.literal('workspace'), symbolSchema]),
  timeframe: z.union([z.literal('workspace'), timeframeSchema]).optional(),
})

/* ---------------------------------------------------------------- windows */

const windowBaseShape = {
  id: windowIdSchema,
  title: z.string().max(80).optional(),
  position: windowPositionSchema,
  contextBinding: windowContextBindingSchema,
  createdBy: z.enum(['user', 'agent']),
}

/** Discriminated on `type` so `window.config` narrows with it — the entire point
 *  of typing config per type rather than as a bag. */
export const financialWindowSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...windowBaseShape, type: z.literal('chart'), config: chartConfigSchema }),
  z.strictObject({
    ...windowBaseShape,
    type: z.literal('market-stats'),
    config: marketStatsConfigSchema,
  }),
  z.strictObject({
    ...windowBaseShape,
    type: z.literal('positions'),
    config: positionsConfigSchema,
  }),
  z.strictObject({
    ...windowBaseShape,
    type: z.literal('orderbook'),
    config: orderbookConfigSchema,
  }),
  z.strictObject({
    ...windowBaseShape,
    type: z.literal('derivatives'),
    config: derivativesConfigSchema,
  }),
  z.strictObject({ ...windowBaseShape, type: z.literal('trades'), config: tradesConfigSchema }),
])

/* -------------------------------------------------------------- workspace */

/**
 * symbol/venue/timeframe carry defaults so resolution is total: no reader has to
 * invent a fallback and `resolveWindowContext` cannot return undefined.
 *
 * There is deliberately no accountAddress here. It used to be, and being desk
 * state made the account a property of the LAYOUT: a save snapshotted it, a
 * load replaced it, so every desk saved before the address was pasted reopened
 * with no account and took the live one down with it. The wallet belongs to the
 * person, not to the arrangement of their windows — it lives in settings.json
 * now (see main/services/settings.ts), and `deserializeWorkspace` lifts it out
 * of the desks that still carry one.
 */
export const workspaceContextSchema = z.strictObject({
  symbol: symbolSchema.default(DEFAULT_SYMBOL),
  venue: venueSchema.default('hyperliquid'),
  timeframe: timeframeSchema.default('15m'),
})

export const workspaceSchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  context: workspaceContextSchema,
  windows: z.array(financialWindowSchema).max(24),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const workspaceSummarySchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  updatedAt: z.string(),
  windowCount: z.number().int().min(0),
})

/* ------------------------------------------------------------ persistence */

/** Bump when a change above can no longer read an older blob. Main's
 *  workspace store persists the envelope opaquely and asks us if it is valid. */
export const SCHEMA_VERSION = 1

export const serializedWorkspaceSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  workspace: workspaceSchema,
})
