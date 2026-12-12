// The agent's action space.
//
// One definition per tool: a zod schema that the reducer parses arguments with,
// and — from that same schema — the JSON Schema handed to the model. There is no
// second, hand-written copy of these shapes anywhere, which is the only way the
// model's idea of a valid call and the reducer's can stay identical.
//
// Descriptions are part of the contract, not decoration: they are the only place
// the model learns that it should not compute geometry, that removing a window
// does not rebalance the desk, and what "workspace" means in a binding.

import { z } from 'zod/v4'
import { LAYOUT_TEMPLATES } from './layout'
import {
  chartConfigSchema,
  tradesConfigSchema,
  derivativesConfigSchema,
  financialWindowTypeSchema,
  GRID_COLS,
  marketStatsConfigSchema,
  orderbookConfigSchema,
  positionsConfigSchema,
  symbolSchema,
  symbolScopedWindowTypeSchema,
  SYMBOL_SCOPED_WINDOW_TYPES,
  timeframeSchema,
  venueSchema,
  windowIdSchema,
  windowPositionSchema,
} from './schemas'

/* -------------------------------------------------------------- tool names */

export const TOOL_NAMES = [
  'get_workspace_state',
  'list_symbols',
  'create_window',
  'remove_window',
  'configure_window',
  'move_window',
  'resize_window',
  'set_workspace_context',
  'set_window_context_binding',
  'compare_symbol',
  'rename_workspace',
  'arrange_workspace',
  'tile_workspace',
  'resize_seam',
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

export function isToolName(value: unknown): value is ToolName {
  return typeof value === 'string' && (TOOL_NAMES as readonly string[]).includes(value)
}

/** What the model emits: Anthropic's `tool_use` block, minus the parts we do not
 *  need. Shaped so a content block can be passed straight through. */
export interface ToolCall {
  name: string
  input?: unknown
}

/* ------------------------------------------------------------ config union */

/**
 * Config as seen by the tool layer: an anyOf over the six per-type shapes, so
 * the model can see that `depth` belongs to an order book and `mode` to
 * derivatives. It is deliberately the loose gate — the reducer re-validates
 * against the window's ACTUAL type and is the one that returns INVALID_CONFIG.
 */
export const anyWindowConfigSchema = z.union([
  chartConfigSchema,
  marketStatsConfigSchema,
  positionsConfigSchema,
  orderbookConfigSchema,
  derivativesConfigSchema,
  tradesConfigSchema,
])

/* ----------------------------------------------------------- arg schemas */

export const getWorkspaceStateArgsSchema = z.strictObject({})

/**
 * The universe, searchable, because it cannot be enumerated.
 *
 * `symbolSchema` was `z.enum(SYMBOLS)` and put three values in front of the
 * model on every turn. The venue lists several hundred, and a JSON Schema is
 * not where several hundred values go — so the schema became a pattern and the
 * model gets a way to ASK instead (`docs/design/symbol-universe.md`, section 3).
 *
 * A query rather than a page cursor: the question a model actually has is "is
 * HYPE listed and how is it spelled", not "give me markets 200 through 250".
 */
export const listSymbolsArgsSchema = z.strictObject({
  query: z
    .string()
    .max(24)
    .optional()
    .describe(
      'Part of a ticker, case-insensitive. Omit it to get the busiest markets. ' +
        'Matches are returned exact first, then by prefix, then anywhere in the name.',
    ),
})

export const createWindowArgsSchema = z.strictObject({
  type: financialWindowTypeSchema.describe('Window type. Only these six exist.'),
  config: anyWindowConfigSchema.optional().describe(
    'Settings for this window type. chart: {symbol?, timeframe?}. market-stats: ' +
      '{symbol?}. orderbook: {symbol?, depth?}. derivatives: {symbol?, mode?}. ' +
      'positions: {followsWorkspaceSymbol?}. trades: {symbol?, limit?}. OMIT symbol unless the user ' +
      'asked for this window to stay on one asset: naming it PINS the window, and ' +
      'a pinned window ignores every later change to the workspace symbol. If you ' +
      'are naming it because this window compares a second asset against what is ' +
      'already on the desk, pin the incumbent windows too — set_window_context_binding ' +
      'them to the symbol they already show, in this same turn. A pinned newcomer ' +
      'beside an unpinned incumbent is the inverse of what it looks like, and leaves ' +
      '"keep X fixed" with nothing to hold.',
  ),
  title: z
    .string()
    .max(80)
    .optional()
    .describe(
      'Override the generated header. ENFORCED, not advice: a title may name an ' +
        'asset only if this window is pinned to that asset, and may not name a ' +
        'metric or window kind it is not showing. A title naming an asset on a ' +
        'window that FOLLOWS the workspace is refused too — it would become wrong ' +
        'the moment the desk moves, with no call in between. A rejected title ' +
        'changes nothing; the error names the offending word. Titles with neither ' +
        '("Squeeze watch", "Overnight risk") are always fine, and omitting it is ' +
        'always safe — the generated header cannot disagree with the window.',
    ),
  position: windowPositionSchema
    .optional()
    .describe(
      'Omit this. Leaving it out lets the layout engine place the window; only ' +
        'supply it when the user asked for an exact spot on the grid.',
    ),
})

export const removeWindowArgsSchema = z.strictObject({
  windowId: windowIdSchema,
})

export const configureWindowArgsSchema = z.strictObject({
  windowId: windowIdSchema,
  config: anyWindowConfigSchema.describe(
    'Keys to change; unnamed keys keep their current value. Setting `symbol` here ' +
      'PINS the window to that symbol and it stops following the workspace — do ' +
      'that only when the user asked for this one window to stay put.',
  ),
})

export const moveWindowArgsSchema = z.strictObject({
  windowId: windowIdSchema,
  x: z.number().int().min(0).max(GRID_COLS - 1).describe('Left edge, 0-11.'),
  y: z.number().int().min(0).describe('Top edge in grid rows.'),
})

export const resizeWindowArgsSchema = z.strictObject({
  windowId: windowIdSchema,
  w: z.number().int().min(1).max(GRID_COLS).describe('Width in columns, 1-12.'),
  h: z.number().int().min(1).describe('Height in grid rows. A full-height window is 20.'),
})

export const setWorkspaceContextArgsSchema = z
  .strictObject({
    symbol: symbolSchema
      .optional()
      .describe(
        'A market the venue lists, spelled as the venue spells it. Not enumerated ' +
          'here — there are several hundred; call list_symbols to search them. An ' +
          'unlisted ticker is refused and nothing changes.',
      ),
    venue: venueSchema.optional(),
    timeframe: timeframeSchema.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Provide at least one of symbol, venue, timeframe',
  })

export const setWindowContextBindingArgsSchema = z
  .strictObject({
    windowId: windowIdSchema,
    symbol: z
      .union([z.literal('workspace'), symbolSchema])
      .optional()
      .describe(
        '"workspace" to follow the workspace symbol, or a symbol to pin it there. ' +
          'Pinning a window to the symbol it already shows holds it where it is; ' +
          'releasing to "workspace" is how it rejoins the desk and moves again.',
      ),
    timeframe: z
      .union([z.literal('workspace'), timeframeSchema])
      .optional()
      .describe('"workspace" to follow the workspace timeframe, or a timeframe to pin it.'),
  })
  .refine((v) => v.symbol !== undefined || v.timeframe !== undefined, {
    message: 'Provide at least one of symbol, timeframe',
  })

/**
 * The two-sided comparison, as one call.
 *
 * `types` deliberately excludes `positions` — see SYMBOL_SCOPED_WINDOW_TYPES.
 * There is no incumbent side to name: it is whatever the workspace symbol
 * already is, which is the point. Letting the model pass it would let the two
 * halves disagree.
 */
export const compareSymbolArgsSchema = z.strictObject({
  symbol: symbolSchema.describe(
    'The asset to bring onto the desk beside what is already there, spelled as the ' +
      'venue spells it — call list_symbols if you are not sure. Must differ from the ' +
      'current workspace symbol; that one is the incumbent.',
  ),
  types: z
    .array(symbolScopedWindowTypeSchema)
    .min(1)
    .max(SYMBOL_SCOPED_WINDOW_TYPES.length)
    .default(['chart'])
    .describe(
      'Window types to create for the new asset, no duplicates. Defaults to a ' +
        'single chart, which is what a bare "compare X" asks for; list more only ' +
        'when the user named what to compare (funding, depth, the tape). ' +
        '`positions` is not offered: it shows the whole account, not one market.',
    ),
  timeframe: timeframeSchema
    .optional()
    .describe('Timeframe for the new chart, if the user asked for one.'),
})

export const renameWorkspaceArgsSchema = z.strictObject({
  name: z.string().min(1).max(120),
})

export const arrangeWorkspaceArgsSchema = z.strictObject({
  primaryWindowId: windowIdSchema
    .optional()
    .describe('The window that should get the largest slot.'),
  importance: z
    .array(windowIdSchema)
    .max(24)
    .optional()
    .describe('Remaining window ids, most important first. Unlisted ids keep their order.'),
})

export const tileWorkspaceArgsSchema = z.strictObject({
  template: z
    .enum(LAYOUT_TEMPLATES)
    .describe(
      'auto: the same patterns arrange_workspace uses, chosen by the layout engine. ' +
        'grid: equal cells — 2x2 for four windows. columns: side by side, full height. ' +
        'rows: stacked, full width. focus-left: one large window on the left with the ' +
        'rest in a column beside it. focus-top: one large window across the top with the ' +
        'rest in a strip below. These six are the whole set; there is no other template.',
    ),
})

/**
 * A wall named by its geometry, because it has none of its own — a seam is
 * whatever the windows currently make it, so there is no id to hand the model.
 * Every field is readable off the `position` of the windows in
 * `get_workspace_state`; a description that did not say so would be a tool the
 * model cannot call.
 */
export const resizeSeamArgsSchema = z.strictObject({
  axis: z
    .enum(['x', 'y'])
    .describe('"x" for a vertical wall between columns, "y" for a horizontal wall between rows.'),
  at: z
    .number()
    .int()
    .min(0)
    .describe(
      'The grid line the wall stands on NOW: the low side ends here and the high side ' +
        'starts here. For an "x" wall between a window at x=0 w=8 and one at x=8, that is 8.',
    ),
  from: z
    .number()
    .int()
    .min(0)
    .describe('Start of the span the wall covers on the OTHER axis, inclusive.'),
  to: z
    .number()
    .int()
    .min(1)
    .describe(
      'End of that span, exclusive. For an "x" wall shared by windows spanning rows 0-13, ' +
        'from is 0 and to is 14.',
    ),
  target: z
    .number()
    .int()
    .min(0)
    .describe(
      'The grid line to move the wall to. Clamped to what the minimum sizes on both ' +
        'sides allow, so an over-ambitious target lands as far as it can go rather ' +
        'than failing.',
    ),
})

/* ------------------------------------------------------- tool definitions */

/** Anthropic's tool shape. Kept structural so nothing here imports the SDK —
 *  this module is loaded in the renderer too, where the SDK does not exist. */
export interface ToolDefinition {
  name: ToolName
  description: string
  input_schema: Record<string, unknown>
}

const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  get_workspace_state:
    'Read the current desk: workspace context and every window with its id, type, ' +
    'title, resolved symbol/timeframe, and grid position. Call this before any ' +
    'substantial change so you refer to windows that actually exist.',
  list_symbols:
    'Read which markets the venue lists. The venue carries several hundred perpetual ' +
    'markets and they are NOT enumerated in any schema, so this is how you find out ' +
    'what exists and exactly how a ticker is spelled. Call it when the user names a ' +
    'market you have not already seen on the desk, or asks what is available. Pass ' +
    '`query` to search — "hy" finds HYPE — and omit it to see the busiest markets. ' +
    'Tickers are case-sensitive on the venue and some are not all-caps (kPEPE, kSHIB): ' +
    'use the spelling this returns. A market this does not list will be REFUSED by ' +
    'every tool that takes a symbol, so it is cheaper to look than to guess.',
  create_window:
    'Add a window. Prefer reconfiguring an existing window over creating a near-' +
    'duplicate. The layout engine chooses the position.',
  remove_window:
    'Delete a window. Remaining windows compact upward but are not rebalanced — ' +
    'call arrange_workspace afterwards if the desk now looks lopsided.',
  configure_window:
    'Change one window settings, leaving the rest of its config alone. Setting `symbol` ' +
    'here PINS the window; it is not how you move the desk to another asset.',
  move_window:
    'Move ONE named window to a grid cell — "put the book on the right", "move ' +
    'positions to the bottom", "get that out of the corner". This is the line ' +
    'between the two kinds of layout call: one window the user pointed at changes ' +
    'place with move_window; the WHOLE desk being restructured is arrange_workspace ' +
    'or tile_workspace. Take x and y from the desk you just read, not from a layout ' +
    'you worked out — you are placing a window in space you can see, not computing a ' +
    'tiling. The desk compacts upward and is NOT retiled afterwards, so a move can ' +
    'leave a hole where the window stood; tile_workspace closes one. A call that ' +
    'lands the window exactly where it already was is REFUSED rather than reported ' +
    'as a move.',
  resize_window:
    'Resize ONE named window — "make the chart bigger", "much bigger", "give the ' +
    'book more height", "make it about two thirds of the screen". One named window ' +
    'changing size is this tool; rebalancing the WHOLE desk is arrange_workspace or ' +
    'tile_workspace. The grid is 12 columns wide and 20 rows tall in view, so read ' +
    'the window current w/h out of the desk and name the size you mean: "bigger" is ' +
    'a step up, "much bigger" is most of the screen, "two thirds of the screen" is ' +
    'about 8 columns. Sizes below the type minimum are raised to it rather than ' +
    'rejected, and a call that therefore changes NOTHING is refused — if you see ' +
    'that refusal the window did not move and you must not tell the user it did. ' +
    'Growing a window does not shrink its neighbours; they are pushed down, which ' +
    'can push the desk below the fold. To take space from the window beside it ' +
    'instead, use resize_seam.',
  set_workspace_context:
    'Change the active symbol, venue or timeframe. Every window bound to "workspace" ' +
    'follows immediately; pinned windows do not move. This is how you switch the ' +
    'whole desk to another asset. The Hyperliquid account is deliberately NOT here: ' +
    'it belongs to the user, not to the desk, and only they can set it.',
  compare_symbol:
    'Put a SECOND asset on the desk beside the one already there, in one call. ' +
    'Pins every window that currently follows the workspace to the workspace symbol ' +
    '(the incumbent), then creates the windows you list pinned to the new symbol. ' +
    'Both sides end up holding their own asset, so a later "keep X fixed and switch ' +
    'the rest" has exactly one meaning. This is the right tool for "compare ETH", ' +
    '"put SOL up against this", "how does ETH look next to BTC". Positions windows ' +
    'are left following on purpose — an account book is not one market. It does not ' +
    'move the workspace symbol and does not rearrange the desk: call ' +
    'arrange_workspace afterwards. It does not check for duplicates either, so read ' +
    'the desk first and list only the types that are missing.',
  set_window_context_binding:
    'Pin a window to its own symbol/timeframe, or release it to follow the workspace ' +
    'again. Use this for "keep that BTC chart fixed while I switch to SOL", and to pin ' +
    'the incumbent side of a comparison to the symbol it already shows. To put a pinned ' +
    'window back onto the desk symbol, RELEASE it to "workspace" and change the ' +
    'workspace symbol — pinning it to the new symbol instead freezes the desk: the ' +
    'workspace symbol never moves, so nothing follows it afterwards.',
  rename_workspace: 'Rename the workspace, e.g. after the user says "save this as X".',
  arrange_workspace:
    'Recompute the WHOLE layout from a deterministic pattern. Say which window is ' +
    'primary and rank the rest; the engine produces the geometry. Use this after ' +
    'adding or removing several windows, or when the user asks for the desk as a ' +
    'whole to be tidied or rebalanced. It is not the tool for a single window: ' +
    '"make the chart bigger" and "move positions down" name one window the user is ' +
    'looking at, and belong to resize_window and move_window — arrange_workspace ' +
    'would relayout everything and is free to hand that window the size it already ' +
    'had, which reads to the user as nothing happening.',
  tile_workspace:
    'Retile the WHOLE desk into a NAMED pattern, when the user says which one they ' +
    'want rather than what matters: "tile this 2x2" (grid), "put them side by side" ' +
    '(columns), "stack them" (rows), "give the chart the big slot on the left" ' +
    '(focus-left), "one big one across the top" (focus-top), "just tidy it up" ' +
    '(auto). arrange_workspace asks the engine what this desk should look like ' +
    'given what you say matters; this asks for a shape the user already named. ' +
    'Every template covers the full width, so it also CLOSES holes that ' +
    'move_window and resize_window leave behind. Window order across the slots is ' +
    'the desk own top-left to bottom-right order, not an importance ranking — if ' +
    'you need a particular window in the big slot, use arrange_workspace instead. ' +
    'If the windows minimum sizes cannot fit the template into the twenty visible ' +
    'rows the desk scrolls, and the summary says so.',
  resize_seam:
    'Move the WALL between two groups of windows: one side grows by exactly what ' +
    'the other gives up, so a desk that filled the screen still does. This is the ' +
    'tool for "give the chart more room", "take some width off the book", "make the ' +
    'left side wider" — resize_window grows one window over its neighbours and can ' +
    'leave the desk holed or below the fold, and this cannot. There is no seam id: ' +
    'name the wall by its geometry, read off the window positions in the desk state ' +
    '— axis, the line it stands on now (at), the span of the other axis over which ' +
    'the two sides meet (from inclusive, to exclusive), and the line you want it on ' +
    '(target). A wall exists only where two groups genuinely meet over that whole ' +
    'span with nothing straddling it; if there is none the call is refused, nothing ' +
    'changes, and resize_window or tile_workspace is the answer instead.',
}

export const TOOL_ARG_SCHEMAS = {
  get_workspace_state: getWorkspaceStateArgsSchema,
  list_symbols: listSymbolsArgsSchema,
  create_window: createWindowArgsSchema,
  remove_window: removeWindowArgsSchema,
  configure_window: configureWindowArgsSchema,
  move_window: moveWindowArgsSchema,
  resize_window: resizeWindowArgsSchema,
  set_workspace_context: setWorkspaceContextArgsSchema,
  set_window_context_binding: setWindowContextBindingArgsSchema,
  compare_symbol: compareSymbolArgsSchema,
  rename_workspace: renameWorkspaceArgsSchema,
  arrange_workspace: arrangeWorkspaceArgsSchema,
  tile_workspace: tileWorkspaceArgsSchema,
  resize_seam: resizeSeamArgsSchema,
} as const satisfies Record<ToolName, z.ZodType>

export type ListSymbolsArgs = z.infer<typeof listSymbolsArgsSchema>
export type CreateWindowArgs = z.infer<typeof createWindowArgsSchema>
export type RemoveWindowArgs = z.infer<typeof removeWindowArgsSchema>
export type ConfigureWindowArgs = z.infer<typeof configureWindowArgsSchema>
export type MoveWindowArgs = z.infer<typeof moveWindowArgsSchema>
export type ResizeWindowArgs = z.infer<typeof resizeWindowArgsSchema>
export type SetWorkspaceContextArgs = z.infer<typeof setWorkspaceContextArgsSchema>
export type SetWindowContextBindingArgs = z.infer<typeof setWindowContextBindingArgsSchema>
export type CompareSymbolArgs = z.infer<typeof compareSymbolArgsSchema>
export type RenameWorkspaceArgs = z.infer<typeof renameWorkspaceArgsSchema>
export type ArrangeWorkspaceArgs = z.infer<typeof arrangeWorkspaceArgsSchema>
export type TileWorkspaceToolArgs = z.infer<typeof tileWorkspaceArgsSchema>
export type ResizeSeamToolArgs = z.infer<typeof resizeSeamArgsSchema>

/**
 * Draft-07 JSON Schema for the input side of a zod schema — defaults and
 * `.optional()` are rendered as the model sees them, not as the parsed output.
 * `$schema` is dropped: the Anthropic API does not want it inside `input_schema`.
 */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(schema, {
    target: 'draft-7',
    io: 'input',
  })
  return rest
}

/** The tool array to hand the Anthropic API verbatim. */
export function workspaceToolDefinitions(): ToolDefinition[] {
  return TOOL_NAMES.map((name) => ({
    name,
    description: TOOL_DESCRIPTIONS[name],
    input_schema: toJsonSchema(TOOL_ARG_SCHEMAS[name]),
  }))
}
