import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TIMEFRAMES, VENUES } from '@shared/primitives'
import { setSymbolUniverse } from '@shared/symbol-universe'
import { applyToolCall, LAYOUT_TEMPLATES } from '@shared/workspace'
import type { ToolCall } from '@shared/workspace'
import { WINDOW_TYPE_ALIASES } from '@shared/workspace/commands'
import type { CommandContext } from '@shared/workspace/commands'
import { emptyWorkspace, workspaceWith } from '@shared/workspace/test-support'
import { classify, parseCommand } from './command-grammar'

const desk = workspaceWith(
  { type: 'chart' },
  { type: 'orderbook' },
  { type: 'trades' },
  { type: 'positions' },
)

/**
 * The venue listing every case below is classified against.
 *
 * Three ordinary markets and three landmines. `OI` collides with the
 * derivatives alias, `TAPE` with the trades one, and `NEW` with a verb — the
 * exact collision the widened universe was expected to bring, and
 * `the closed vocabularies still win` below is where it is held.
 *
 * Installed for the whole file: `classify` reads the process cache, and a
 * grammar test with no universe would be a test of the cold-start path wearing
 * every other test's name.
 */
const UNIVERSE = ['BTC', 'ETH', 'SOL', 'HYPE', 'OI', 'TAPE', 'NEW']

beforeAll(() => setSymbolUniverse(UNIVERSE))
afterAll(() => setSymbolUniverse(null))

/** The desk symbol the fixture starts on — asserted against rather than
 *  hardcoded, so a different default does not quietly change what these cases
 *  mean. */
const DESK_SYMBOL = desk.context.symbol
const OTHER_SYMBOL = UNIVERSE.find((symbol) => symbol !== DESK_SYMBOL)!

function idOf(type: string): string {
  const window = desk.windows.find((w) => w.type === type)
  if (!window) throw new Error(`fixture has no ${type}`)
  return window.id
}

function on(type: string | null): CommandContext {
  return { workspace: desk, focusedWindowId: type === null ? null : idOf(type) }
}

const NO_FOCUS = on(null)
const EMPTY: CommandContext = { workspace: emptyWorkspace(), focusedWindowId: null }

/* ------------------------------------------------------------------ table */

/**
 * The table. One row per input, and the fall-through rows are the point of it:
 * the thing this module decides is whether a keystroke becomes a tool call, and
 * half of that decision is refusing to.
 */
const TABLE: { input: string; ctx: CommandContext; call: ToolCall }[] = [
  // Bare context — order-tolerant, because the sets are disjoint.
  { input: 'eth', ctx: NO_FOCUS, call: { name: 'set_workspace_context', input: { symbol: 'ETH' } } },
  { input: 'ETH', ctx: NO_FOCUS, call: { name: 'set_workspace_context', input: { symbol: 'ETH' } } },
  { input: '4h', ctx: NO_FOCUS, call: { name: 'set_workspace_context', input: { timeframe: '4h' } } },
  {
    input: 'eth 4h',
    ctx: NO_FOCUS,
    call: { name: 'set_workspace_context', input: { symbol: 'ETH', timeframe: '4h' } },
  },
  {
    input: '4h eth',
    ctx: NO_FOCUS,
    call: { name: 'set_workspace_context', input: { symbol: 'ETH', timeframe: '4h' } },
  },
  {
    input: 'hyperliquid',
    ctx: NO_FOCUS,
    call: { name: 'set_workspace_context', input: { venue: 'hyperliquid' } },
  },

  // Windows.
  { input: 'chart', ctx: NO_FOCUS, call: { name: 'create_window', input: { type: 'chart' } } },
  { input: 'book', ctx: NO_FOCUS, call: { name: 'create_window', input: { type: 'orderbook' } } },
  { input: 'new book', ctx: NO_FOCUS, call: { name: 'create_window', input: { type: 'orderbook' } } },
  { input: 'add tape', ctx: NO_FOCUS, call: { name: 'create_window', input: { type: 'trades' } } },
  {
    input: 'chart eth 4h',
    ctx: NO_FOCUS,
    call: {
      name: 'create_window',
      input: { type: 'chart', config: { symbol: 'ETH', timeframe: '4h' } },
    },
  },
  {
    input: '4h chart eth',
    ctx: NO_FOCUS,
    call: {
      name: 'create_window',
      input: { type: 'chart', config: { symbol: 'ETH', timeframe: '4h' } },
    },
  },
  {
    input: 'book eth',
    ctx: NO_FOCUS,
    call: { name: 'create_window', input: { type: 'orderbook', config: { symbol: 'ETH' } } },
  },

  // Per-type settings on the focused window.
  {
    input: 'book 50',
    ctx: on('orderbook'),
    call: {
      name: 'configure_window',
      input: { windowId: idOf('orderbook'), config: { depth: 50 } },
    },
  },
  {
    input: 'tape 100',
    ctx: on('trades'),
    call: { name: 'configure_window', input: { windowId: idOf('trades'), config: { limit: 100 } } },
  },

  // Layout.
  { input: 'tile grid', ctx: NO_FOCUS, call: { name: 'tile_workspace', input: { template: 'grid' } } },
  { input: 'grid', ctx: NO_FOCUS, call: { name: 'tile_workspace', input: { template: 'grid' } } },
  { input: 'tile', ctx: NO_FOCUS, call: { name: 'tile_workspace', input: { template: 'auto' } } },
  {
    input: 'cols',
    ctx: NO_FOCUS,
    call: { name: 'tile_workspace', input: { template: 'columns' } },
  },
  { input: 'arrange', ctx: NO_FOCUS, call: { name: 'arrange_workspace', input: {} } },
  { input: 'tidy', ctx: NO_FOCUS, call: { name: 'arrange_workspace', input: {} } },

  // Comparison.
  {
    input: `compare ${OTHER_SYMBOL.toLowerCase()}`,
    ctx: NO_FOCUS,
    call: { name: 'compare_symbol', input: { symbol: OTHER_SYMBOL } },
  },
  {
    input: `compare ${OTHER_SYMBOL.toLowerCase()} book`,
    ctx: NO_FOCUS,
    call: { name: 'compare_symbol', input: { symbol: OTHER_SYMBOL, types: ['orderbook'] } },
  },

  // The focused window.
  {
    input: 'pin',
    ctx: on('chart'),
    call: {
      name: 'set_window_context_binding',
      input: { windowId: idOf('chart'), symbol: DESK_SYMBOL },
    },
  },
  {
    input: `pin ${OTHER_SYMBOL.toLowerCase()}`,
    ctx: on('chart'),
    call: {
      name: 'set_window_context_binding',
      input: { windowId: idOf('chart'), symbol: OTHER_SYMBOL },
    },
  },
  {
    input: 'unpin',
    ctx: on('chart'),
    call: {
      name: 'set_window_context_binding',
      input: { windowId: idOf('chart'), symbol: 'workspace' },
    },
  },
  {
    input: 'release',
    ctx: on('chart'),
    call: {
      name: 'set_window_context_binding',
      input: { windowId: idOf('chart'), symbol: 'workspace' },
    },
  },
  {
    input: 'close',
    ctx: on('trades'),
    call: { name: 'remove_window', input: { windowId: idOf('trades') } },
  },
  {
    input: 'rename Overnight risk',
    ctx: NO_FOCUS,
    call: { name: 'rename_workspace', input: { name: 'Overnight risk' } },
  },
]

/** Inputs that must NOT parse. Every one of these goes to the agent verbatim. */
const FALL_THROUGH: { input: string; ctx: CommandContext; why: string }[] = [
  { input: '', ctx: NO_FOCUS, why: 'nothing typed' },
  { input: '   ', ctx: NO_FOCUS, why: 'whitespace only' },
  { input: 'make the chart bigger', ctx: NO_FOCUS, why: 'this is the agent’s job' },
  { input: 'zzz', ctx: NO_FOCUS, why: 'an unknown word' },
  { input: 'chart zzz', ctx: NO_FOCUS, why: 'one unknown word poisons the line' },
  { input: 'eth btc', ctx: NO_FOCUS, why: 'two symbols have no single meaning' },
  { input: 'chart eth btc', ctx: NO_FOCUS, why: 'same, with a verb in front' },
  { input: 'tile grid rows', ctx: NO_FOCUS, why: 'two templates' },
  { input: 'chart 50', ctx: on('chart'), why: 'a chart has no numeric setting' },
  { input: 'book 4h', ctx: NO_FOCUS, why: 'a timeframe belongs to a chart' },
  { input: 'compare', ctx: NO_FOCUS, why: 'nothing to compare' },
  { input: `compare ${OTHER_SYMBOL} positions`, ctx: NO_FOCUS, why: 'positions is not one market' },
  { input: 'rename', ctx: NO_FOCUS, why: 'no name given' },
  { input: 'arrange now', ctx: NO_FOCUS, why: 'arrange takes no argument' },
  { input: 'unpin eth', ctx: on('chart'), why: 'release takes no argument' },
  { input: 'close chart', ctx: on('chart'), why: 'close acts on the focused window only' },
  { input: '50', ctx: on('orderbook'), why: 'a bare number names no setting' },
]

/** Recognised, but with nothing to act on. These must not reach the agent —
 *  the model cannot know which window the user is looking at either. */
const BLOCKED: { input: string; ctx: CommandContext; match: RegExp }[] = [
  { input: 'pin', ctx: NO_FOCUS, match: /focused/i },
  { input: 'close', ctx: NO_FOCUS, match: /focused/i },
  { input: 'unpin', ctx: NO_FOCUS, match: /focused/i },
  { input: 'book 50', ctx: NO_FOCUS, match: /focused/i },
  { input: 'book 50', ctx: on('chart'), match: /chart, not an order book/i },
  { input: 'tile grid', ctx: EMPTY, match: /add a window/i },
  { input: 'arrange', ctx: EMPTY, match: /add a window/i },
  {
    input: `compare ${DESK_SYMBOL.toLowerCase()}`,
    ctx: NO_FOCUS,
    match: /already the desk symbol/i,
  },
]

/* ------------------------------------------------------------------ tests */

describe('the grammar (2.3)', () => {
  for (const row of TABLE) {
    it(`"${row.input}" compiles to ${row.call.name}`, () => {
      const parsed = parseCommand(row.input, row.ctx)
      expect(parsed.kind, JSON.stringify(parsed)).toBe('call')
      if (parsed.kind !== 'call') return
      expect(parsed.call).toEqual(row.call)
      expect(parsed.label.length).toBeGreaterThan(0)
    })
  }

  for (const row of FALL_THROUGH) {
    it(`"${row.input}" is not a command — ${row.why}`, () => {
      expect(parseCommand(row.input, row.ctx).kind).toBe('none')
    })
  }

  for (const row of BLOCKED) {
    it(`"${row.input}" is recognised but has nothing to act on`, () => {
      const parsed = parseCommand(row.input, row.ctx)
      expect(parsed.kind, JSON.stringify(parsed)).toBe('blocked')
      if (parsed.kind !== 'blocked') return
      expect(parsed.message).toMatch(row.match)
    })
  }
})

describe('what the grammar hands the reducer', () => {
  // The spine again, from the other end: a parse is only worth anything if the
  // shared reducer accepts it.
  it('produces a call the reducer applies, for every row in the table', () => {
    for (const row of TABLE) {
      const parsed = parseCommand(row.input, row.ctx)
      if (parsed.kind !== 'call') throw new Error(`"${row.input}" did not parse`)
      const outcome = applyToolCall(row.ctx.workspace, parsed.call)
      expect(outcome.result.ok, `"${row.input}": ${JSON.stringify(outcome.result)}`).toBe(true)
    }
  })

  // The one deliberate exception, and it is a design statement: range checking
  // belongs to the reducer, not to a second copy of it here. `book 500` is a
  // command — it is just a refused one, and the refusal is instant and specific
  // where a trip to the agent would be neither.
  it('lets the reducer refuse an out-of-range value rather than checking twice', () => {
    const parsed = parseCommand('book 500', on('orderbook'))
    expect(parsed.kind).toBe('call')
    if (parsed.kind !== 'call') return

    const outcome = applyToolCall(desk, parsed.call)
    expect(outcome.result.ok).toBe(false)
    expect(outcome.workspace).toBe(desk)
  })

  it('pins to what the window shows, and releases back to the workspace', () => {
    const pin = parseCommand('pin', on('chart'))
    if (pin.kind !== 'call') throw new Error('pin did not parse')

    const pinned = applyToolCall(desk, pin.call).workspace
    const again = parseCommand('pin', { workspace: pinned, focusedWindowId: idOf('chart') })

    expect(again.kind).toBe('call')
    if (again.kind !== 'call') return
    expect(again.call.input).toEqual({ windowId: idOf('chart'), symbol: 'workspace' })
  })
})

describe('token classification', () => {
  // This assertion used to include SYMBOLS and it cannot any more: the venue's
  // listing is not a set this repo owns, and asserting it shares no word with
  // the alias table would be asserting something about Hyperliquid's product
  // decisions. What IS still ours, and still has to be disjoint, is every
  // CLOSED vocabulary — an alias colliding with a template is a bug here.
  it('puts every word of every closed vocabulary in exactly one category', () => {
    const seen = new Map<string, string>()

    function claim(word: string, kind: string): void {
      const held = seen.get(word.toLowerCase())
      expect(held === undefined || held === kind, `"${word}" is both ${held} and ${kind}`).toBe(true)
      seen.set(word.toLowerCase(), kind)
    }

    for (const timeframe of TIMEFRAMES) claim(timeframe, 'timeframe')
    for (const venue of VENUES) claim(venue, 'venue')
    for (const alias of Object.keys(WINDOW_TYPE_ALIASES)) claim(alias, 'type')
    for (const template of LAYOUT_TEMPLATES) claim(template, 'template')
  })

  it('classifies each vocabulary word as its own kind', () => {
    for (const timeframe of TIMEFRAMES)
      expect(classify(timeframe)).toEqual({ kind: 'timeframe', value: timeframe })
    for (const template of LAYOUT_TEMPLATES)
      expect(classify(template)).toEqual({ kind: 'template', value: template })
    for (const [alias, type] of Object.entries(WINDOW_TYPE_ALIASES))
      expect(classify(alias)).toEqual({ kind: 'type', value: type })
  })

  it('reads a listed market as a market, in the venue spelling', () => {
    expect(classify('hype')).toEqual({ kind: 'symbol', value: 'HYPE' })
    expect(classify('HYPE')).toEqual({ kind: 'symbol', value: 'HYPE' })
  })

  it('leaves a word the venue does not list unknown, so the line reaches the agent', () => {
    // The rule at the top of the module: never guess. `wif` is a real market on
    // some venue, and on a venue that does not list it, it is not a market.
    expect(classify('wif')).toEqual({ kind: 'unknown', value: 'wif' })
  })

  // The collision, made concrete. The universe above lists OI, TAPE and
  // NEW; every one of them shadows something closed, and the fix is position
  // plus a sigil rather than a widened alias table — special-casing these three
  // names would make the rule depend on which markets exist today.
  describe('the closed vocabularies still win', () => {
    it('reads oi as the derivatives window, on a venue that lists a market called OI', () => {
      expect(classify('oi')).toEqual({ kind: 'type', value: 'derivatives' })
    })

    it('reads tape as the trades window, on a venue that lists a market called TAPE', () => {
      expect(classify('tape')).toEqual({ kind: 'type', value: 'trades' })
    })

    it('reads new as the verb, on a venue that lists a market called NEW', () => {
      const parse = parseCommand('new book', NO_FOCUS)
      expect(parse.kind).toBe('call')
      if (parse.kind !== 'call') return
      expect(parse.call.name).toBe('create_window')
      expect(parse.call.input).toMatchObject({ type: 'orderbook' })
    })

    it('reaches the shadowed market through the sigil', () => {
      expect(classify('$oi')).toEqual({ kind: 'symbol', value: 'OI' })
      expect(classify('$tape')).toEqual({ kind: 'symbol', value: 'TAPE' })
      expect(classify('$new')).toEqual({ kind: 'symbol', value: 'NEW' })
    })

    it('carries the sigil all the way to a call that moves the desk', () => {
      const parse = parseCommand('$oi', NO_FOCUS)
      expect(parse.kind).toBe('call')
      if (parse.kind !== 'call') return
      expect(parse.call).toEqual({
        name: 'set_workspace_context',
        input: { symbol: 'OI' },
      })
    })

    it('is a ticker or it is nothing — the sigil never falls back to a keyword', () => {
      // `$chart` is not "the chart window with a decoration". A word wearing the
      // sigil has said what it is, and the venue lists no market called CHART.
      expect(classify('$chart')).toEqual({ kind: 'unknown', value: '$chart' })
    })
  })

  it('turns no word into a market while the universe has not loaded', () => {
    // The strict twin of the reducer's gate, and the difference is the point:
    // the gate must pass a saved desk offline, the PARSER must not turn every
    // unrecognised word a person types into a market.
    setSymbolUniverse(null)
    try {
      expect(classify('eth')).toEqual({ kind: 'unknown', value: 'eth' })
      expect(classify('$eth')).toEqual({ kind: 'unknown', value: '$eth' })
      expect(classify('4h')).toEqual({ kind: 'timeframe', value: '4h' })
    } finally {
      setSymbolUniverse(UNIVERSE)
    }
  })

  it('reads a run of digits as a number and anything else as unknown', () => {
    expect(classify('50')).toEqual({ kind: 'number', value: 50 })
    expect(classify('50x')).toEqual({ kind: 'unknown', value: '50x' })
    expect(classify('Bigger')).toEqual({ kind: 'unknown', value: 'bigger' })
  })
})
