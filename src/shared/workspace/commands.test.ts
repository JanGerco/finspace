import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TIMEFRAMES } from '../primitives'
import { setSymbolUniverse } from '../symbol-universe'
import {
  availableCommands,
  boundCommands,
  commandById,
  commandForHotkey,
  COMMANDS,
  COMMAND_TOOLS,
  focusedWindow,
  marketCommands,
  PALETTE_EXCLUDED_TOOLS,
  searchCommands,
  WINDOW_TYPE_ALIASES,
} from './commands'
import type { CommandContext } from './commands'
import { LAYOUT_TEMPLATES } from './layout'
import { applyToolCall } from './reducer'
import { FINANCIAL_WINDOW_TYPES, GRID_COLS } from './schemas'
import { TOOL_ARG_SCHEMAS, TOOL_NAMES } from './tools'
import { emptyWorkspace, workspaceWith } from './test-support'
import { MIN_WINDOW_SIZE } from './types'

/** A desk with one window of every type that carries a per-type setting, so a
 *  focused-window command has something to bind to whichever it needs. */
const desk = workspaceWith(
  { type: 'chart' },
  { type: 'orderbook' },
  { type: 'derivatives' },
  { type: 'positions' },
)

function ctxOn(type: string | null = null): CommandContext {
  const window = type === null ? undefined : desk.windows.find((w) => w.type === type)
  return { workspace: desk, focusedWindowId: window?.id ?? null }
}

const NO_FOCUS = ctxOn(null)

/**
 * A venue listing, busiest first, twelve long.
 *
 * Longer than the nine markets that get a digit binding and than the five
 * offered at rest, so both caps are asserted against a universe that actually
 * exceeds them. `kPEPE` is spelled the way Hyperliquid spells it: the `k` means
 * 1000x and upper-casing it names a market the exchange does not have.
 */
const UNIVERSE = [
  'BTC',
  'ETH',
  'SOL',
  'HYPE',
  'SUI',
  'kPEPE',
  'DOGE',
  'AVAX',
  'ATOM',
  'LINK',
  'ARB',
  'OP',
]

// Every market row is a function of this, so it is installed for the file and
// cleared after. A suite that left a universe behind would decide the outcome
// of whichever file vitest ran next in the same process.
beforeEach(() => setSymbolUniverse(UNIVERSE))
afterEach(() => setSymbolUniverse(null))

describe('the command registry (2.1)', () => {
  // The guarantee the whole file exists for: a fourteenth tool fails here until
  // someone decides whether the keyboard can reach it.
  it('accounts for every tool, as an entry or as a stated exclusion', () => {
    const offered = new Set(COMMAND_TOOLS)
    const excluded = new Set(PALETTE_EXCLUDED_TOOLS)

    for (const tool of TOOL_NAMES) {
      expect(offered.has(tool) || excluded.has(tool), `${tool} is neither offered nor excluded`).toBe(
        true,
      )
      expect(offered.has(tool) && excluded.has(tool), `${tool} is both`).toBe(false)
    }
  })

  it('derives one entry per timeframe, window type and template', () => {
    const ids = COMMANDS.map((command) => command.id)

    for (const timeframe of TIMEFRAMES) expect(ids).toContain(`context.timeframe.${timeframe}`)
    for (const type of FINANCIAL_WINDOW_TYPES) expect(ids).toContain(`window.create.${type}`)
    for (const template of LAYOUT_TEMPLATES) expect(ids).toContain(`layout.tile.${template}`)
  })

  it('keeps markets OUT of the fixed registry, however many the venue lists', () => {
    // The registry holds the groups the protocol bounds. Markets are the
    // venue's business — twelve here, several hundred on Hyperliquid — and a
    // registry that grew with them would bury every other row it has.
    const ids = COMMANDS.map((command) => command.id)
    expect(ids.filter((id) => id.startsWith('context.symbol.'))).toEqual([])
    expect(ids.filter((id) => id.startsWith('compare.'))).toEqual([])
  })

  it('derives the market rows from the universe, capped, busiest first', () => {
    const resting = marketCommands()
    expect(resting.filter((c) => c.group === 'context').map((c) => c.id)).toEqual([
      'context.symbol.BTC',
      'context.symbol.ETH',
      'context.symbol.SOL',
      'context.symbol.HYPE',
      'context.symbol.SUI',
    ])
    expect(resting.filter((c) => c.group === 'compare').map((c) => c.id)).toEqual([
      'compare.BTC',
      'compare.ETH',
      'compare.SOL',
      'compare.HYPE',
      'compare.SUI',
    ])
  })

  it('reaches a market past the resting cap through the query', () => {
    // OP is twelfth and nothing offers it until someone types. That is the
    // whole reason this group is a function of the query.
    expect(marketCommands().map((c) => c.id)).not.toContain('context.symbol.OP')
    expect(marketCommands('op').map((c) => c.id)).toContain('context.symbol.OP')
  })

  it('matches the venue spelling case-insensitively without rewriting it', () => {
    // Typed lower case, offered as `kPEPE`, because that is the ticker the
    // exchange actually has.
    expect(marketCommands('kpepe').map((c) => c.id)).toContain('context.symbol.kPEPE')
  })

  it('offers no market at all while the universe has not loaded', () => {
    setSymbolUniverse(null)
    expect(marketCommands()).toEqual([])
    expect(marketCommands('btc')).toEqual([])
    // And no fixed row is touched by that.
    expect(availableCommands(NO_FOCUS).some((c) => c.group === 'window')).toBe(true)
  })

  it('reaches exactly the tools the dynamic group claims', () => {
    const reached = new Set(marketCommands().map((command) => command.tool))
    expect([...reached].sort()).toEqual(['compare_symbol', 'set_workspace_context'])
  })

  it('has unique ids and unique hotkeys', () => {
    const ids = COMMANDS.map((command) => command.id)
    expect(new Set(ids).size).toBe(ids.length)

    const chords = COMMANDS.map((command) => command.hotkey).filter(
      (chord): chord is string => chord !== undefined,
    )
    expect(new Set(chords).size).toBe(chords.length)
  })

  it('binds the digits to the venue order, not to an alphabet', () => {
    // `Ctrl+1..9` used to be `SYMBOLS[0..8]`, which was alphabetical by
    // accident. They are the venue's own ranking now — busiest first — which is
    // what keeps the binding learnable as the flow moves.
    expect(commandForHotkey('Ctrl+1')?.id).toBe('context.symbol.BTC')
    expect(commandForHotkey('Ctrl+4')?.id).toBe('context.symbol.HYPE')
    expect(commandForHotkey('Ctrl+9')?.id).toBe('context.symbol.ATOM')
    // Ten markets in there is no tenth digit key: LINK, ARB and OP carry no
    // binding, and the palette is how they are reached.
    expect(boundCommands().map((c) => c.id)).not.toContain('context.symbol.LINK')

    expect(commandForHotkey('Ctrl+Shift+1')?.id).toBe(`layout.tile.${LAYOUT_TEMPLATES[0]}`)
    expect(commandForHotkey('P')?.id).toBe('focused.pin')
    expect(commandForHotkey('Ctrl+K')).toBeUndefined()
  })

  it('has unique hotkeys across the fixed rows and the market rows together', () => {
    // The two lists are built apart, so this is the seam a clash would appear
    // at: a `Ctrl+3` on a template and a `Ctrl+3` on the third market are each
    // unique within their own list.
    const chords = boundCommands().map((command) => command.hotkey)
    expect(new Set(chords).size).toBe(chords.length)
  })

  it('binds no digit while the universe has not loaded', () => {
    setSymbolUniverse(null)
    expect(commandForHotkey('Ctrl+1')).toBeUndefined()
  })
})

describe('what a command compiles to', () => {
  // The spine. Every builder emits something the shared reducer accepts — not
  // "a ToolCall shape", but a call that this desk actually applies.
  it('emits a call the tool schema accepts, for every command that can run', () => {
    for (const type of [null, 'derivatives', 'positions', 'orderbook']) {
      const ctx = ctxOn(type)
      for (const command of availableCommands(ctx)) {
        const built = command.build(ctx)
        expect(built, command.id).not.toBeNull()
        const parsed = TOOL_ARG_SCHEMAS[command.tool].safeParse(built?.input ?? {})
        expect(parsed.success, `${command.id}: ${JSON.stringify(built)}`).toBe(true)
      }
    }
  })

  /* Dispatched as the palette dispatches them — `createdBy: 'command'` — which
     is the only origin under which every offered row is meant to be applicable.
     The one legitimate refusal is a window already at a limit, and it is
     asserted here rather than exempted: if a row starts failing for any other
     reason, or starts failing in the MODEL's words, this is where it surfaces. */
  it('applies through applyToolCall, refusing only at a size limit', () => {
    const ctx = ctxOn('derivatives')
    for (const command of availableCommands(ctx)) {
      const built = command.build(ctx)
      if (built === null) continue

      const outcome = applyToolCall(desk, built, { createdBy: 'command' })
      if (outcome.result.ok) continue

      expect(command.tool, `${command.id}: ${JSON.stringify(outcome.result)}`).toBe('resize_window')
      expect(outcome.result.message).toContain('already')
      // Never the model's copy. This is the sentence a person reads.
      expect(outcome.result.message).not.toContain('do not report')
    }
  })

  it('offers nothing that needs a focused window when there is none', () => {
    const focused = availableCommands(NO_FOCUS).filter((command) => command.group === 'focused')
    expect(focused).toEqual([])
  })

  it('drops the desk symbol and the incumbent comparison', () => {
    const current = desk.context.symbol
    const ids = availableCommands(NO_FOCUS).map((command) => command.id)

    expect(ids).not.toContain(`context.symbol.${current}`)
    expect(ids).not.toContain(`compare.${current}`)

    const other = UNIVERSE.find((symbol) => symbol !== current)
    expect(ids).toContain(`context.symbol.${other}`)
    expect(ids).toContain(`compare.${other}`)
  })

  it('drops the timeframe the desk is already on', () => {
    const ids = availableCommands(NO_FOCUS).map((command) => command.id)
    expect(ids).not.toContain(`context.timeframe.${desk.context.timeframe}`)
  })

  it('offers no tiling on an empty desk', () => {
    const ids = availableCommands({ workspace: emptyWorkspace(), focusedWindowId: null }).map(
      (command) => command.id,
    )
    expect(ids.some((id) => id.startsWith('layout.'))).toBe(false)
    expect(ids).toContain('window.create.chart')
  })
})

describe('pinning the focused window', () => {
  const ctx = ctxOn('chart')
  const chart = focusedWindow(ctx)

  it('pins a following window to the symbol it is showing, not to the desk', () => {
    const call = commandById('focused.pin')?.build(ctx)
    expect(call).toEqual({
      name: 'set_window_context_binding',
      input: { windowId: chart?.id, symbol: desk.context.symbol },
    })
  })

  // The toggle, and the half that is easy to get wrong: releasing has to say
  // "workspace", not the symbol — pinning it to the symbol it already shows
  // would freeze the window a second time.
  it('releases a pinned window back to the workspace', () => {
    const pinned = applyToolCall(desk, {
      name: 'set_window_context_binding',
      input: { windowId: chart?.id, symbol: desk.context.symbol },
    }).workspace

    const call = commandById('focused.pin')?.build({
      workspace: pinned,
      focusedWindowId: chart?.id ?? null,
    })

    expect(call).toEqual({
      name: 'set_window_context_binding',
      input: { windowId: chart?.id, symbol: 'workspace' },
    })
  })
})

describe('per-type settings on the focused window', () => {
  it('offers the derivatives modes it is not already on', () => {
    const ids = availableCommands(ctxOn('derivatives')).map((command) => command.id)
    expect(ids).toContain('focused.derivatives.funding')
    expect(ids).toContain('focused.derivatives.open-interest')
    // The default, and therefore the one in force — a command that would change
    // nothing is not offered.
    expect(ids).not.toContain('focused.derivatives.summary')
  })

  it('offers derivatives modes only while a derivatives window is focused', () => {
    const ids = availableCommands(ctxOn('orderbook')).map((command) => command.id)
    expect(ids.some((id) => id.startsWith('focused.derivatives.'))).toBe(false)
    expect(ids).toContain('focused.close')
  })

  it('flips the positions window between the symbol and the account', () => {
    const call = commandById('focused.positions.account')?.build(ctxOn('positions'))
    expect(call?.name).toBe('configure_window')
    expect(call?.input).toMatchObject({ config: { followsWorkspaceSymbol: false } })
  })
})

describe('search', () => {
  it('keeps registry order for a blank query', () => {
    expect(searchCommands(COMMANDS, '   ').map((c) => c.id)).toEqual(COMMANDS.map((c) => c.id))
  })

  it('puts a title prefix above a mere containment', () => {
    const ranked = searchCommands(COMMANDS, 'tile')
    expect(ranked[0]?.id.startsWith('layout.tile.')).toBe(true)
  })

  it('finds a window type by an alias nobody put in the title', () => {
    expect(searchCommands(COMMANDS, 'book')[0]?.id).toBe('window.create.orderbook')
    expect(searchCommands(COMMANDS, 'tape')[0]?.id).toBe('window.create.trades')
  })

  it('is order-tolerant across words', () => {
    const forward = searchCommands(COMMANDS, 'tile grid')[0]?.id
    const backward = searchCommands(COMMANDS, 'grid tile')[0]?.id
    expect(forward).toBe('layout.tile.grid')
    expect(backward).toBe('layout.tile.grid')
  })

  it('requires every word to match something', () => {
    expect(searchCommands(COMMANDS, 'tile zzzz')).toEqual([])
  })

  it('matches a subsequence, so a typo-free abbreviation still lands', () => {
    expect(searchCommands(COMMANDS, 'mktstats').map((c) => c.id)).toContain(
      'window.create.market-stats',
    )
  })

  it('returns nothing for a query that matches nothing', () => {
    expect(searchCommands(COMMANDS, 'qqqqzzz')).toEqual([])
  })
})

describe('the alias table', () => {
  // The aliases are shared with the grammar. Every type must at least answer to
  // its own name there, or `chart eth 4h` stops parsing the day a type is added.
  it('maps every window type by its own name', () => {
    for (const type of FINANCIAL_WINDOW_TYPES) {
      expect(WINDOW_TYPE_ALIASES[type]).toBe(type)
    }
  })

  it('maps every alias to a real window type', () => {
    for (const type of Object.values(WINDOW_TYPE_ALIASES)) {
      expect(FINANCIAL_WINDOW_TYPES).toContain(type)
    }
  })
})

/* ------------------------------------------------------------- geometry */

/* The two tools that came OUT of `PALETTE_EXCLUDED_TOOLS` when `createdBy:
   'command'` landed. They were excluded because a palette resize that changed
   nothing would have answered the person who typed it with copy written for a
   language model — a wording problem, not a geometry one. */
describe('geometry a fixed row can hold', () => {
  it('offers a step, not a size, and keeps it on the grid', () => {
    const ctx = ctxOn('chart')
    const chart = focusedWindow(ctx)!

    const bigger = commandById('focused.size.bigger')?.build(ctx)
    expect(bigger?.name).toBe('resize_window')
    const grown = bigger?.input as { w: number; h: number }
    expect(grown.w).toBeGreaterThanOrEqual(chart.position.w)
    expect(chart.position.x + grown.w).toBeLessThanOrEqual(GRID_COLS)

    const smaller = commandById('focused.size.smaller')?.build(ctx)
    const shrunk = smaller?.input as { w: number; h: number }
    expect(shrunk.w).toBeLessThanOrEqual(chart.position.w)
    // Never below the type's floor — the reducer would clamp it back and the
    // call would be a no-op that only looked like a resize.
    expect(shrunk.w).toBeGreaterThanOrEqual(MIN_WINDOW_SIZE[chart.type].w)
    expect(shrunk.h).toBeGreaterThanOrEqual(MIN_WINDOW_SIZE[chart.type].h)
  })

  /* The exception to this file's own rule, stated as a test so it cannot be
     "tidied" back. A window already as big as it goes is not a command with
     nothing to act on — it is a command whose answer is a sentence, and the
     `command` origin is what makes that sentence readable. */
  it('still offers a resize that has nowhere to go, so it can say so', () => {
    const full = workspaceWith({ type: 'chart', position: { x: 0, y: 0, w: 12, h: 20 } })
    const ctx = { workspace: full, focusedWindowId: full.windows[0]!.id }

    const call = commandById('focused.size.bigger')?.build(ctx)
    expect(call).not.toBeNull()

    const refused = applyToolCall(full, call!, { createdBy: 'command' })
    expect(refused.result.ok).toBe(false)
    expect(refused.result.ok === false ? refused.result.message : '').not.toContain('do not report')
  })

  it('moves a wall rather than leaving a hole, when there is a wall to move', () => {
    // Two windows side by side, so there is one wall and it is unambiguous.
    // The desk-wide fixture above is placed by `findSlot`, which does not
    // promise a clean boundary anywhere.
    const split = workspaceWith(
      { type: 'chart', position: { x: 0, y: 0, w: 6, h: 12 } },
      { type: 'orderbook', position: { x: 6, y: 0, w: 6, h: 12 } },
    )
    const ctx = { workspace: split, focusedWindowId: split.windows[0]!.id }

    const call = commandById('focused.seam.take')?.build(ctx)
    expect(call, 'this desk has no seam beside the chart').not.toBeNull()
    expect(call!.name).toBe('resize_seam')
    const outcome = applyToolCall(ctx.workspace, call!, { createdBy: 'command' })
    expect(outcome.result.ok, JSON.stringify(outcome.result)).toBe(true)
    // A wall move is not a resize: what one side gains the other gives up, so
    // the desk covers exactly the cells it covered before.
    const cells = (workspace: typeof ctx.workspace): number =>
      workspace.windows.reduce((sum, w) => sum + w.position.w * w.position.h, 0)
    expect(cells(outcome.workspace)).toBe(cells(ctx.workspace))
  })

  it('offers no wall to move on a desk with one window', () => {
    const alone = workspaceWith({ type: 'chart' })
    const ctx = { workspace: alone, focusedWindowId: alone.windows[0]!.id }
    // `resizeSeam` clamps rather than refusing, so a step with no headroom would
    // come back ok reading "moved the boundary from 6 to 6" — a success that did
    // nothing, which is the lie the no-op refusals exist to prevent.
    expect(commandById('focused.seam.take')?.build(ctx)).toBeNull()
    expect(commandById('focused.seam.give')?.build(ctx)).toBeNull()
  })

  it('states why each remaining tool has no row', () => {
    // Not a list to be emptied. These four are excluded for reasons that the
    // origin fix did not touch, and the file says which. `list_symbols` is the
    // newest: the palette IS that answer, rendered where a hand can click one.
    expect([...PALETTE_EXCLUDED_TOOLS].sort()).toEqual([
      'get_workspace_state',
      'list_symbols',
      'move_window',
      'rename_workspace',
    ])
  })
})
