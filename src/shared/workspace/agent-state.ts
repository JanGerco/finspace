// The workspace as the model sees it.
//
// This blob is re-sent on every turn, so every field pays rent in tokens. What
// earns its place is anything the model needs to turn a phrase into a window id:
// "make the chart larger", "remove the funding window", "keep the bottom-right
// chart on ETH". Everything else — createdAt, createdBy, schemaVersion, the
// grid constants, config keys equal to their defaults — is dropped.
//
// Resolved values, not raw ones. The model should never have to run the binding
// rules in its head to work out what a window is currently showing.

import type { Symbol, Timeframe } from '../primitives'
import { describeWindow, resolveWindowContext } from './context'
import { GRID_COLS } from './schemas'
import type { FinancialWindowType, Workspace, WindowPosition } from './types'

/** Coarse position label. The model needs "the bottom-right chart" to resolve, and a
 *  two-word region is far cheaper for the model to match on than reasoning about
 *  {x:8,y:14,w:4,h:6} — which it would get wrong. */
export type WindowRegion =
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'center'
  | 'full-width'

export interface AgentWindowView {
  id: string
  type: FinancialWindowType
  title: string
  /** Already resolved through the context binding. Every window type on the
   *  desk shows one asset, so this is unconditional. */
  symbol: Symbol
  /** Charts only — nothing else renders a timeframe. */
  timeframe?: Timeframe
  /** Whether a workspace symbol change will move this window. */
  symbolSource: 'workspace' | 'pinned'
  /** Type-specific settings only; symbol/timeframe are reported above. */
  settings?: Record<string, string | number | boolean>
  position: WindowPosition
  region: WindowRegion
}

export interface AgentWorkspaceState {
  name: string
  context: {
    symbol: Symbol
    venue: string
    timeframe: Timeframe
  }
  /** So the model can read positions without a system-prompt lookup. */
  grid: { cols: number }
  windows: AgentWindowView[]
}

export function getAgentWorkspaceState(workspace: Workspace): AgentWorkspaceState {
  const extent = workspaceExtent(workspace)

  return {
    name: workspace.name,
    context: {
      symbol: workspace.context.symbol,
      venue: workspace.context.venue,
      timeframe: workspace.context.timeframe,
    },
    grid: { cols: GRID_COLS },
    windows: workspace.windows.map((window) => {
      const resolved = resolveWindowContext(window, workspace)
      return {
        id: window.id,
        type: window.type,
        title: describeWindow(window, resolved),
        symbol: resolved.symbol,
        ...(window.type === 'chart' ? { timeframe: resolved.timeframe } : {}),
        symbolSource: window.contextBinding.symbol === 'workspace' ? 'workspace' : 'pinned',
        ...settingsOf(window.type, window.config),
        position: window.position,
        region: regionOf(window.position, extent),
      }
    }),
  }
}

/** Only the config keys that are not already reported as resolved symbol or
 *  timeframe — i.e. the ones that genuinely distinguish two windows of a type. */
function settingsOf(
  type: FinancialWindowType,
  config: Record<string, unknown>,
): { settings?: Record<string, string | number | boolean> } {
  switch (type) {
    case 'orderbook':
      return { settings: { depth: Number(config['depth']) } }
    case 'derivatives':
      return { settings: { mode: String(config['mode']) } }
    case 'positions':
      return { settings: { followsWorkspaceSymbol: Boolean(config['followsWorkspaceSymbol']) } }
    default:
      return {}
  }
}

interface Extent {
  rows: number
}

function workspaceExtent(workspace: Workspace): Extent {
  const rows = workspace.windows.reduce(
    (max, w) => Math.max(max, w.position.y + w.position.h),
    0,
  )
  return { rows: Math.max(rows, 1) }
}

/**
 * A window is 'full-width' when it spans (nearly) the whole grid; otherwise it
 * gets whichever of top/bottom and left/right it clearly occupies, and drops a
 * qualifier it does not — a full-height window on the left is 'left', not
 * 'top-left'. A window that dominates neither axis is 'center'.
 *
 * Both axes are judged by COVERAGE rather than midpoint. An 8-wide primary
 * anchored at column 0 has its midpoint near the middle of the grid but reads,
 * correctly, as the left-hand window; a full-height window has its midpoint in
 * the lower half only by rounding.
 */
function regionOf(position: WindowPosition, extent: Extent): WindowRegion {
  if (position.w >= GRID_COLS - 1) return 'full-width'

  const horizontal = majority(position.x, position.w, GRID_COLS / 2, 'left', 'right')
  const vertical = majority(position.y, position.h, extent.rows / 2, 'top', 'bottom')

  if (vertical === undefined) return horizontal ?? 'center'
  if (horizontal === undefined) return vertical
  return `${vertical}-${horizontal}`
}

/** Which side of `boundary` the span mostly sits on, or undefined when it
 *  straddles it. A 2:1 majority counts as clear; anything closer does not. */
function majority<A extends string, B extends string>(
  start: number,
  size: number,
  boundary: number,
  before: A,
  after: B,
): A | B | undefined {
  const end = start + size
  const first = Math.max(0, Math.min(end, boundary) - start)
  const second = Math.max(0, end - Math.max(start, boundary))
  if (first >= second * 2) return before
  if (second >= first * 2) return after
  return undefined
}
