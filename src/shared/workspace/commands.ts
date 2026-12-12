// The command registry — one declarative list of everything a
// hand can ask for without writing a sentence.
//
// Three things about this file are load-bearing.
//
// **Every command compiles to a `ToolCall`.** Not to a store method, not to a
// reducer function — to the same `{ name, input }` the model emits. That is
// what makes the palette and the hotkeys a THIRD caller of the one action
// layer rather than a second dispatch path beside it. `build` is the
// whole surface: the caller hands the result to `applyToolCall` and is done.
//
// **The list is derived, not written.** Timeframes, window types, layout
// templates and derivatives modes are read out of `primitives.ts`,
// `schemas.ts` and `layout.ts`, so a seventh window type is a palette row
// nobody has to remember to add.
//
// **Markets are derived too, and they are NOT in that list.** They used to be:
// `COMMANDS` carried one row per member of `SYMBOLS` and one compare row
// beside it, which is six rows at three markets and six hundred at the venue's
// whole listing — in the venue's order, with nine of them holding a `Ctrl+N`
// binding nobody could learn. So the fixed registry keeps only the groups whose
// SIZE is bounded by the protocol, and markets come from `marketCommands`,
// which is a function of the query and the loaded universe. Same `Command`
// shape, same `call()` helper, same `ToolCall` out the other end: it is one
// registry with a dynamic group, not a second dispatch path.
// See `docs/design/symbol-universe.md`, section 6.
//
// **A command that cannot run right now returns `null`.** Half of these need a
// focused window and there is not always one; `compare BTC` is meaningless on a
// desk already showing BTC. Returning null keeps them out of the palette
// instead of dispatching a call the reducer will refuse, which would spend a
// keystroke to produce an error message.

import { z } from 'zod/v4'
import { TIMEFRAMES, VENUES, type Symbol } from '../primitives'
import { commonSymbols, searchSymbols } from '../symbol-universe'
import { isSymbolPinned, resolveWindowContext } from './context'
import { findSeams, LAYOUT_TEMPLATES, LAYOUT_TEMPLATE_LABELS } from './layout'
import {
  derivativesModeSchema,
  FINANCIAL_WINDOW_TYPES,
  GRID_COLS,
  GRID_VIEWPORT_ROWS,
} from './schemas'
import { TOOL_ARG_SCHEMAS } from './tools'
import type { ToolCall, ToolName } from './tools'
import { MIN_WINDOW_SIZE, WINDOW_TYPE_LABELS } from './types'
import type { FinancialWindow, FinancialWindowType, Workspace } from './types'

/* --------------------------------------------------------------- context */

/**
 * What a builder is allowed to know.
 *
 * `focusedWindowId` is VIEW state and must stay that way — it belongs to the
 * renderer's store and never to a `Workspace`, or a saved desk starts carrying
 * a cursor. This module only reads it.
 */
export interface CommandContext {
  workspace: Workspace
  focusedWindowId: string | null
}

export function focusedWindow(ctx: CommandContext): FinancialWindow | null {
  if (ctx.focusedWindowId === null) return null
  return ctx.workspace.windows.find((w) => w.id === ctx.focusedWindowId) ?? null
}

/* --------------------------------------------------------------- commands */

/** Sections of the palette, in the order they are offered. */
export const COMMAND_GROUPS = ['context', 'window', 'layout', 'compare', 'focused'] as const
export type CommandGroup = (typeof COMMAND_GROUPS)[number]

export const COMMAND_GROUP_LABELS: Record<CommandGroup, string> = {
  context: 'Desk',
  window: 'Windows',
  layout: 'Layout',
  compare: 'Compare',
  focused: 'Focused window',
}

export interface Command {
  /** Stable across sessions — the recents list and telemetry key on it. */
  id: string
  title: string
  group: CommandGroup
  /** Extra words that should find this command. The title is searched too, so
   *  these are the words that are NOT in it: aliases, and what a trader calls
   *  the thing rather than what the header does. */
  keywords: readonly string[]
  /**
   * Default binding, in the chord format `useHotkeys` produces: modifiers in
   * the order `Ctrl+Shift+`, then a single key name — `Ctrl+1`, `Ctrl+Shift+4`,
   * `P`. The hook resolves a keystroke by looking the chord up HERE rather than
   * carrying a second table, so a hint in the palette cannot drift from the key
   * that actually fires.
   */
  hotkey?: string
  /** The tool this compiles to. Present so the coverage test can be written,
   *  and so a help surface can group by action rather than by wording. */
  tool: ToolName
  /** The call, or null when this command has nothing to act on right now. */
  build: (ctx: CommandContext) => ToolCall | null
}

/* ----------------------------------------------------------------- helpers */

/** The INPUT side of a tool's schema — what a caller may pass, with defaults
 *  still optional. Typing `call` against it makes a builder that emits a shape
 *  the reducer would refuse a compile error rather than a runtime failure. */
type ToolInput<N extends ToolName> = z.input<(typeof TOOL_ARG_SCHEMAS)[N]>

function call<N extends ToolName>(name: N, input: ToolInput<N>): ToolCall {
  return { name, input }
}

/**
 * Digit chords, capped at 9 because there is no tenth digit key.
 *
 * A tenth symbol simply has no default binding — it is still in the palette,
 * which is the surface that scales. The cap lives here rather than in a comment
 * because the derivation has to keep working when the set grows.
 */
function digitHotkey(index: number, shift: boolean): string | undefined {
  if (index >= 9) return undefined
  return `Ctrl+${shift ? 'Shift+' : ''}${index + 1}`
}

/* ------------------------------------------------------------- type words */

/**
 * What a trader types for a window type, beyond the type's own name.
 *
 * Shared with the grammar on purpose: `book 50` and a palette search for
 * "book" have to mean the same window, and two alias tables would drift the
 * first time one of them gained a word.
 */
export const WINDOW_TYPE_ALIASES: Readonly<Record<string, FinancialWindowType>> = {
  chart: 'chart',
  candles: 'chart',
  book: 'orderbook',
  orderbook: 'orderbook',
  depth: 'orderbook',
  tape: 'trades',
  trades: 'trades',
  stats: 'market-stats',
  'market-stats': 'market-stats',
  derivatives: 'derivatives',
  derivs: 'derivatives',
  funding: 'derivatives',
  oi: 'derivatives',
  positions: 'positions',
  pos: 'positions',
}

/** The aliases pointing at one type, for its search keywords. */
function aliasesFor(type: FinancialWindowType): string[] {
  return Object.entries(WINDOW_TYPE_ALIASES)
    .filter(([, value]) => value === type)
    .map(([word]) => word)
}

/* ------------------------------------------------------------- geometry */

/**
 * How much one command moves.
 *
 * Two units on a 12-wide, 20-tall grid: big enough to see, small enough that
 * pressing it twice is still a sentence you meant. A step rather than a size is
 * the whole reason geometry can live in a FIXED row at all — a row cannot carry
 * an x and a y, but "more" and "less" need no arguments.
 */
const RESIZE_STEP = 2

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high)
}

/**
 * Grow or shrink the focused window by a step, clamped to the grid.
 *
 * **This one emits at its limit rather than returning null**, which is a
 * deliberate exception to the rule at the top of this file, and the reason
 * `ReducerOptions.createdBy` grew a `'command'` member. A window already as big
 * as it goes is not a command with nothing to act on — it is a command whose
 * answer is "it is already 12x20", and a person who typed it needs to be told
 * that. Hiding the row instead would make the palette's contents flicker with
 * geometry and leave a deliberate keystroke with no response at all.
 *
 * The reducer says it, in the user's words, because the palette dispatches with
 * `createdBy: 'command'`. Under `'agent'` the same call is still refused in the
 * model's words, and that must not change.
 */
function resizeCall(ctx: CommandContext, direction: 1 | -1): ToolCall | null {
  const window = focusedWindow(ctx)
  if (window === null) return null

  const { x, w, h } = window.position
  const min = MIN_WINDOW_SIZE[window.type]
  const step = direction * RESIZE_STEP

  return call('resize_window', {
    windowId: window.id,
    // `GRID_COLS - x` rather than `GRID_COLS`: growing must not push the window
    // off the right edge, which `fitsGrid` would refuse outright.
    w: clamp(w + step, min.w, GRID_COLS - x),
    // A window taller than the viewport is a window you have to scroll to, so
    // the screen is the ceiling even though the schema allows twice it.
    h: clamp(h + step, min.h, GRID_VIEWPORT_ROWS),
  })
}

/**
 * Move the wall between this window and its neighbour, so the desk stays full.
 *
 * The difference from `resizeCall` is the neighbour: growing a window leaves a
 * hole beside it, and moving the wall takes the space from whoever is there.
 * On a tiled desk that is almost always what was meant, and it is the only way
 * to say it without naming coordinates.
 *
 * A vertical wall is preferred over a horizontal one because a trading desk is
 * columns first — "give the chart more room" means wider far more often than it
 * means taller.
 *
 * Null when the wall cannot move: `resizeSeam` clamps rather than refusing, so
 * a step with no headroom would come back `ok` reading "moved the boundary from
 * 6 to 6" — a success that did nothing, which is exactly the lie the no-op
 * refusals elsewhere exist to prevent.
 */
function seamCall(ctx: CommandContext, direction: 1 | -1): ToolCall | null {
  const window = focusedWindow(ctx)
  if (window === null) return null

  const seams = findSeams(ctx.workspace.windows)
  // `lowIds` are the windows that GROW when the wall moves up-axis, so a wall
  // this window is on the low side of is the one it can take space across.
  const wall =
    seams.find((seam) => seam.axis === 'x' && seam.lowIds.includes(window.id)) ??
    seams.find((seam) => seam.axis === 'y' && seam.lowIds.includes(window.id))
  if (wall === undefined) return null

  const target = clamp(wall.at + direction * RESIZE_STEP, wall.min, wall.max)
  if (target === wall.at) return null

  return call('resize_seam', {
    axis: wall.axis,
    at: wall.at,
    from: wall.from,
    to: wall.to,
    target,
  })
}

/* ----------------------------------------------------------- the registry */

function contextCommands(): Command[] {
  const timeframes: Command[] = TIMEFRAMES.map((timeframe) => ({
    id: `context.timeframe.${timeframe}`,
    title: `Timeframe ${timeframe}`,
    group: 'context',
    keywords: [timeframe, 'timeframe', 'interval', 'candle'],
    tool: 'set_workspace_context',
    build: (ctx) =>
      ctx.workspace.context.timeframe === timeframe
        ? null
        : call('set_workspace_context', { timeframe }),
  }))

  // Derived like the rest, and absent while there is one venue: a command that
  // can only ever say what the desk already says is a row in the way. The
  // moment VENUES gains a member this produces one entry per venue with no edit
  // here, which is the whole point of deriving it.
  const venues: Command[] =
    VENUES.length < 2
      ? []
      : VENUES.map((venue) => ({
          id: `context.venue.${venue}`,
          title: `Venue ${venue}`,
          group: 'context',
          keywords: [venue, 'venue', 'exchange'],
          tool: 'set_workspace_context',
          build: (ctx) =>
            ctx.workspace.context.venue === venue ? null : call('set_workspace_context', { venue }),
        }))

  return [...timeframes, ...venues]
}

/* ------------------------------------------------------------- the markets */

/**
 * Market rows offered when nothing has been typed.
 *
 * Five, because a palette that opens onto three hundred markets has buried
 * every other row it has. The venue orders its universe busiest first, so these
 * are the markets someone is actually trading rather than the first five
 * alphabetically — and anything outside them is one keystroke away, which is
 * what the search is for.
 */
const MARKETS_AT_REST = 5

/** Market rows offered for a query. Wider than the resting list because the
 *  query has already narrowed it, and a search that shows three matches out of
 *  eleven is a search you cannot trust. */
const MARKETS_PER_QUERY = 8

/** Markets that get a digit binding. `Ctrl+1..9`, and there is no tenth digit
 *  key — see `digitHotkey`. */
const DIGIT_MARKETS = 9

/**
 * The digit binding for a market, or none.
 *
 * Read off `commonSymbols` rather than off whatever list the caller is
 * building, so `Ctrl+1` means the same market whether the palette is resting or
 * showing search results. The venue order is what makes it learnable: today
 * that is BTC, ETH, SOL; on a venue whose flow has moved it is whatever moved.
 */
function marketHotkey(symbol: Symbol): string | undefined {
  const at = commonSymbols(DIGIT_MARKETS).indexOf(symbol)
  return at < 0 ? undefined : digitHotkey(at, false)
}

/** Two rows per market — point the desk at it, or bring it up beside what is
 *  already there — kept in two blocks so they land in their own palette
 *  groups. */
function marketRows(symbols: readonly Symbol[]): Command[] {
  const switches: Command[] = symbols.map((symbol) => ({
    id: `context.symbol.${symbol}`,
    title: `Switch the desk to ${symbol}`,
    group: 'context',
    keywords: [symbol, 'symbol', 'asset', 'market', 'switch'],
    hotkey: marketHotkey(symbol),
    tool: 'set_workspace_context',
    build: (ctx) =>
      ctx.workspace.context.symbol === symbol ? null : call('set_workspace_context', { symbol }),
  }))

  const compares: Command[] = symbols.map((symbol) => ({
    id: `compare.${symbol}`,
    title: `Compare ${symbol}`,
    group: 'compare',
    keywords: [symbol, 'compare', 'against', 'beside'],
    tool: 'compare_symbol',
    // The tool refuses a comparison against the incumbent itself, and it is
    // right to; offering it and then reporting the refusal would be a command
    // whose only possible outcome is an error message.
    build: (ctx) =>
      ctx.workspace.context.symbol === symbol ? null : call('compare_symbol', { symbol }),
  }))

  return [...switches, ...compares]
}

/**
 * The market rows for a query, or the resting set when there is none.
 *
 * Empty while the universe has not loaded, which is the honest answer: the
 * palette cannot offer a market it has not been told exists. Every other row is
 * unaffected, and the grammar still reaches any well-formed ticker — see
 * `listedSymbol`.
 */
export function marketCommands(query = ''): Command[] {
  const found =
    query.trim() === ''
      ? commonSymbols(MARKETS_AT_REST)
      : searchSymbols(query, MARKETS_PER_QUERY)
  return marketRows(found)
}

/** Every row that carries a binding, fixed and dynamic. The one source both the
 *  hotkey listener and the help sheet read, so a listed binding is still the
 *  key that fires. */
export function boundCommands(): (Command & { hotkey: string })[] {
  return [...COMMANDS, ...marketRows(commonSymbols(DIGIT_MARKETS))].filter(
    (command): command is Command & { hotkey: string } => command.hotkey !== undefined,
  )
}

function windowCommands(): Command[] {
  return FINANCIAL_WINDOW_TYPES.map((type) => ({
    id: `window.create.${type}`,
    title: `New ${WINDOW_TYPE_LABELS[type]}`,
    group: 'window',
    keywords: ['add', 'new', 'window', ...aliasesFor(type)],
    tool: 'create_window',
    // No config: a bare "new chart" follows the desk. Naming a symbol here
    // would PIN it (see `defaultContextBinding`), which is the opposite of what
    // someone adding a window to the desk in front of them means.
    build: () => call('create_window', { type }),
  }))
}

function layoutCommands(): Command[] {
  const templates: Command[] = LAYOUT_TEMPLATES.map((template, index) => ({
    id: `layout.tile.${template}`,
    title: `Tile ${LAYOUT_TEMPLATE_LABELS[template].toLowerCase()}`,
    group: 'layout',
    keywords: [template, 'tile', 'layout', 'arrange'],
    hotkey: digitHotkey(index, true),
    tool: 'tile_workspace',
    build: (ctx) =>
      ctx.workspace.windows.length === 0 ? null : call('tile_workspace', { template }),
  }))

  return [
    ...templates,
    {
      id: 'layout.arrange',
      title: 'Tidy the desk',
      group: 'layout',
      keywords: ['arrange', 'rebalance', 'tidy', 'layout'],
      tool: 'arrange_workspace',
      build: (ctx) => (ctx.workspace.windows.length === 0 ? null : call('arrange_workspace', {})),
    },
  ]
}

function focusedCommands(): Command[] {
  const modes: Command[] = derivativesModeSchema.options.map((mode) => ({
    id: `focused.derivatives.${mode}`,
    title: `Derivatives: ${mode.replace('-', ' ')}`,
    group: 'focused',
    keywords: [mode, 'derivatives', 'funding', 'mode'],
    tool: 'configure_window',
    build: (ctx) => {
      const window = focusedWindow(ctx)
      if (window === null || window.type !== 'derivatives') return null
      if (window.config.mode === mode) return null
      return call('configure_window', { windowId: window.id, config: { mode } })
    },
  }))

  const positions: Command[] = [true, false].map((follows) => ({
    id: `focused.positions.${follows ? 'symbol' : 'account'}`,
    title: follows ? 'Positions: this symbol only' : 'Positions: the whole account',
    group: 'focused',
    keywords: ['positions', 'account', follows ? 'filter' : 'all'],
    tool: 'configure_window',
    build: (ctx) => {
      const window = focusedWindow(ctx)
      if (window === null || window.type !== 'positions') return null
      if (window.config.followsWorkspaceSymbol === follows) return null
      return call('configure_window', {
        windowId: window.id,
        config: { followsWorkspaceSymbol: follows },
      })
    },
  }))

  const geometry: Command[] = [
    {
      id: 'focused.size.bigger',
      title: 'Make this window bigger',
      group: 'focused',
      keywords: ['bigger', 'grow', 'larger', 'expand', 'size'],
      tool: 'resize_window',
      build: (ctx) => resizeCall(ctx, 1),
    },
    {
      id: 'focused.size.smaller',
      title: 'Make this window smaller',
      group: 'focused',
      keywords: ['smaller', 'shrink', 'reduce', 'size'],
      tool: 'resize_window',
      build: (ctx) => resizeCall(ctx, -1),
    },
    {
      id: 'focused.seam.take',
      title: 'Take room from the window beside it',
      group: 'focused',
      keywords: ['wider', 'widen', 'room', 'space', 'seam', 'boundary', 'neighbour'],
      tool: 'resize_seam',
      build: (ctx) => seamCall(ctx, 1),
    },
    {
      id: 'focused.seam.give',
      title: 'Give room back to the window beside it',
      group: 'focused',
      keywords: ['narrower', 'narrow', 'room', 'space', 'seam', 'boundary', 'neighbour'],
      tool: 'resize_seam',
      build: (ctx) => seamCall(ctx, -1),
    },
  ]

  return [
    {
      // ONE command, not a pin and a release, because `P` is one key. The title
      // says both halves rather than changing under the cursor: a row whose
      // words depend on which window is focused is a row you cannot learn.
      id: 'focused.pin',
      title: 'Pin / release this window',
      group: 'focused',
      keywords: ['pin', 'unpin', 'release', 'follow', 'hold'],
      hotkey: 'P',
      tool: 'set_window_context_binding',
      build: (ctx) => {
        const window = focusedWindow(ctx)
        if (window === null) return null
        // Pinning binds to what the window SHOWS, not to the desk symbol — the
        // two are the same for a following window and different for one already
        // pinned, and "hold this where it is" means the former.
        const symbol = isSymbolPinned(window)
          ? 'workspace'
          : resolveWindowContext(window, ctx.workspace).symbol
        return call('set_window_context_binding', { windowId: window.id, symbol })
      },
    },
    {
      id: 'focused.close',
      title: 'Close this window',
      group: 'focused',
      keywords: ['close', 'remove', 'delete'],
      tool: 'remove_window',
      build: (ctx) => {
        const window = focusedWindow(ctx)
        return window === null ? null : call('remove_window', { windowId: window.id })
      },
    },
    ...geometry,
    ...modes,
    ...positions,
  ]
}

/**
 * The FIXED list, in palette order. Built once at module load — it is data.
 *
 * Everything here is bounded by the protocol: six window types, six timeframes,
 * six templates, one venue, the focused-window actions. Markets are not here
 * and must not come back — `marketCommands` is the group whose size is the
 * venue business rather than ours.
 */
export const COMMANDS: readonly Command[] = [
  ...contextCommands(),
  ...windowCommands(),
  ...layoutCommands(),
  ...focusedCommands(),
]

/**
 * Tools with no palette entry, and why.
 *
 * Named rather than implied, so `commands.test.ts` can assert that every member
 * of `TOOL_NAMES` is either offered or listed here. A fourteenth tool then
 * fails the suite until someone decides which it is, instead of quietly never
 * reaching the keyboard.
 *
 *   get_workspace_state  a read, and the answer is the screen already in front
 *                        of the user
 *   list_symbols         a read, and the palette IS the answer: the market rows
 *                        are that same universe, searched by the same query,
 *                        rendered where someone can click one. A row that
 *                        printed a list of tickers into a tool result would be
 *                        the model's affordance wearing a person's clothes
 *   move_window          the one piece of geometry a fixed row genuinely cannot
 *                        hold: it needs an x AND a y, no relative step means
 *                        anything on a vertically compacted desk — a window
 *                        pushed down floats straight back — and the mouse
 *                        expresses it perfectly. `WindowMove` is the surface
 *   rename_workspace     free text, which a fixed row cannot hold; the grammar
 *                        takes it as `rename <name>` instead
 *
 * `resize_window` and `resize_seam` were here too, and are not any more. They
 * came out because the reason they were excluded was the ORIGIN problem, not
 * the geometry: a palette resize that changed nothing would have answered the
 * person who typed it with copy written for a language model. `createdBy:
 * 'command'` fixed that, so a step — bigger, smaller, take room, give it
 * back — is now a row like any other, and `resize_seam` finally has a caller
 * that is not a mouse.
 */
export const PALETTE_EXCLUDED_TOOLS: readonly ToolName[] = [
  'get_workspace_state',
  'list_symbols',
  'move_window',
  'rename_workspace',
]

/**
 * Tools reached only by the dynamic market rows.
 *
 * Named rather than computed from `marketCommands()`, because that function
 * returns nothing while the universe has not loaded — and a coverage test whose
 * answer depends on whether a fetch has come back is not a coverage test.
 * `commands.test.ts` drives a universe through `marketCommands` and asserts the
 * rows reach exactly these, so the constant cannot drift from the builders.
 */
const MARKET_COMMAND_TOOLS = [
  'set_workspace_context',
  'compare_symbol',
] as const satisfies readonly ToolName[]

/** Every tool the registry actually reaches, fixed rows and market rows alike. */
export const COMMAND_TOOLS: readonly ToolName[] = [
  ...new Set<ToolName>([...COMMANDS.map((command) => command.tool), ...MARKET_COMMAND_TOOLS]),
]

/* ------------------------------------------------------------------ lookup */

export function commandById(id: string): Command | undefined {
  return COMMANDS.find((command) => command.id === id)
}

/** The command bound to a chord, if any. `useHotkeys` reads this. */
export function commandForHotkey(chord: string): Command | undefined {
  return boundCommands().find((command) => command.hotkey === chord)
}

/**
 * Commands that can act on this desk right now, in palette order.
 *
 * `query` reaches the market rows and nothing else: the fixed rows are ranked
 * by `searchCommands` afterwards, as they always were, while the market rows
 * have to be FOUND before they can be ranked — there is no list of three
 * hundred to filter.
 *
 * The sort is by group and it is stable, which is what keeps the palette
 * section headers to one per section: the dynamic rows belong to `context` and
 * `compare` and would otherwise land after `focused`, printing "Desk" twice.
 */
export function availableCommands(ctx: CommandContext, query = ''): Command[] {
  return [...marketCommands(query), ...COMMANDS]
    .filter((command) => command.build(ctx) !== null)
    .sort((a, b) => COMMAND_GROUPS.indexOf(a.group) - COMMAND_GROUPS.indexOf(b.group))
}

/* ------------------------------------------------------------------ search */

/** True when every character of `needle` appears in `haystack`, in order. */
function isSubsequence(haystack: string, needle: string): boolean {
  let at = 0
  for (const char of haystack) {
    if (char === needle[at]) at += 1
    if (at === needle.length) return true
  }
  return needle.length === 0
}

/**
 * How well one string answers one word of a query. Higher is better, null is
 * no match.
 *
 * The tiers are the whole ranking: a string that STARTS with what was typed
 * beats one that contains it at a word boundary, which beats one that merely
 * contains it, which beats a subsequence. Typing "cha" has to put "New Chart"
 * above "Switch the desk to BTC" even though both contain those letters.
 */
function scoreOne(haystack: string, needle: string): number | null {
  const at = haystack.toLowerCase().indexOf(needle)
  if (at === 0) return 100
  if (at > 0) return /[\s-]/.test(haystack[at - 1] ?? '') ? 70 : 50
  return isSubsequence(haystack.toLowerCase(), needle) ? 20 : null
}

/**
 * Rank commands against a query. A blank query keeps registry order.
 *
 * Words are ANDed rather than matched as one string, so "tile grid" and "grid
 * tile" both find the same row — the same order tolerance the grammar has, for
 * the same reason: nobody remembers which way round they typed it.
 */
export function searchCommands(commands: readonly Command[], query: string): Command[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return [...commands]

  const scored: { command: Command; score: number; at: number }[] = []

  commands.forEach((command, at) => {
    let total = 0
    for (const word of words) {
      // The title is worth more than a keyword hit: keywords exist to make a
      // command findable, the title is what the user is actually reading.
      const title = scoreOne(command.title, word)
      const keyword = command.keywords.reduce<number | null>((best, candidate) => {
        const score = scoreOne(candidate, word)
        return score === null ? best : Math.max(best ?? 0, score)
      }, null)

      if (title === null && keyword === null) return
      total += Math.max(title === null ? 0 : title + 10, keyword ?? 0)
    }
    scored.push({ command, score: total, at })
  })

  // Registry order breaks ties, so the list never reshuffles between two
  // keystrokes that score the same.
  scored.sort((a, b) => (b.score === a.score ? a.at - b.at : b.score - a.score))
  return scored.map((entry) => entry.command)
}
