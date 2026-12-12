// Types for the workspace protocol — all derived from schemas.ts with z.infer.
//
// Nothing in here is hand-written structure. If you want to change the shape of
// a Workspace, change the schema; the type follows. That is the only way the
// model's JSON Schema, the runtime validation and the compiler can agree.

import type { z } from 'zod/v4'
import type { Symbol, Timeframe } from '../primitives'
import type {
  tradesConfigSchema,
  chartConfigSchema,
  derivativesConfigSchema,
  derivativesModeSchema,
  financialWindowSchema,
  financialWindowTypeSchema,
  marketStatsConfigSchema,
  orderbookConfigSchema,
  positionsConfigSchema,
  serializedWorkspaceSchema,
  windowContextBindingSchema,
  windowPositionSchema,
  workspaceContextSchema,
  workspaceSchema,
  workspaceSummarySchema,
} from './schemas'

export type FinancialWindowType = z.infer<typeof financialWindowTypeSchema>
export type DerivativesMode = z.infer<typeof derivativesModeSchema>

export type ChartConfig = z.infer<typeof chartConfigSchema>
export type MarketStatsConfig = z.infer<typeof marketStatsConfigSchema>
export type PositionsConfig = z.infer<typeof positionsConfigSchema>
export type OrderbookConfig = z.infer<typeof orderbookConfigSchema>
export type DerivativesConfig = z.infer<typeof derivativesConfigSchema>
export type TradesConfig = z.infer<typeof tradesConfigSchema>

export type WindowPosition = z.infer<typeof windowPositionSchema>
export type WindowContextBinding = z.infer<typeof windowContextBindingSchema>

/** Discriminated on `type`: narrowing a FinancialWindow narrows its config. */
export type FinancialWindow = z.infer<typeof financialWindowSchema>

/** The config of one specific window type, for code that is already narrowed. */
export type WindowConfigFor<T extends FinancialWindowType> = Extract<
  FinancialWindow,
  { type: T }
>['config']

export type WorkspaceContext = z.infer<typeof workspaceContextSchema>
export type Workspace = z.infer<typeof workspaceSchema>
export type WorkspaceSummary = z.infer<typeof workspaceSummarySchema>
export type SerializedWorkspace = z.infer<typeof serializedWorkspaceSchema>

/** What a window is actually showing, once binding and context are resolved. */
export interface ResolvedWindowContext {
  symbol: Symbol
  timeframe: Timeframe
}

/* --------------------------------------------------- window type metadata */

/**
 * Minimum sizes. Enforced by the reducer on every resize, so a window can
 * never be shrunk — by drag or by tool call — into something that cannot render
 * its own header. A chart needs width for candles; the agent window needs height
 * for a conversation.
 */
export const MIN_WINDOW_SIZE: Record<FinancialWindowType, { w: number; h: number }> = {
  chart: { w: 4, h: 6 },
  'market-stats': { w: 2, h: 4 },
  positions: { w: 4, h: 4 },
  orderbook: { w: 2, h: 6 },
  derivatives: { w: 2, h: 4 },
  trades: { w: 3, h: 5 },
}

/** What a window gets when nobody asked for a size — used by `findSlot`. */
export const DEFAULT_WINDOW_SIZE: Record<FinancialWindowType, { w: number; h: number }> = {
  chart: { w: 8, h: 12 },
  'market-stats': { w: 4, h: 6 },
  positions: { w: 6, h: 6 },
  orderbook: { w: 3, h: 10 },
  derivatives: { w: 4, h: 6 },
  trades: { w: 4, h: 10 },
}

export const WINDOW_TYPE_LABELS: Record<FinancialWindowType, string> = {
  chart: 'Chart',
  'market-stats': 'Market Stats',
  positions: 'Positions',
  orderbook: 'Order Book',
  derivatives: 'Derivatives',
  trades: 'Time & Sales',
}

/** Hard cap on desk size. The agent is enthusiastic; twelve windows is already
 *  more than a 1440p screen reads well, and an unbounded loop is a real failure
 *  mode when a model decides every symbol deserves its own chart. */
export const MAX_WINDOWS = 12
