import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { setSymbolUniverse } from '@shared/symbol-universe'
import type { ToolCall, ToolResult } from '@shared/workspace'
import type { CommandContext } from '@shared/workspace/commands'
import { workspaceWith } from '@shared/workspace/test-support'
import { CommandPalette, type CommandPaletteProps } from './CommandPalette'

const desk = workspaceWith({ type: 'chart' }, { type: 'orderbook' })
const CHART_ID = desk.windows[0]!.id

/**
 * A venue listing, busiest first, longer than the five markets the palette
 * offers at rest — so `DEEP_MARKET` below is genuinely unreachable until
 * someone types, which is the behaviour this file has to pin.
 */
const UNIVERSE = ['BTC', 'ETH', 'SOL', 'HYPE', 'SUI', 'kPEPE', 'DOGE']
const OTHER_SYMBOL = UNIVERSE.find((symbol) => symbol !== desk.context.symbol)!
/** Seventh, so past the resting cap. */
const DEEP_MARKET = 'DOGE'

beforeAll(() => setSymbolUniverse(UNIVERSE))
afterAll(() => setSymbolUniverse(null))

const OK: ToolResult = { ok: true, summary: 'done', windowIds: [] }
const REFUSED: ToolResult = { ok: false, error: 'INVALID_CONFIG', message: 'depth must be 1-100.' }

let onDispatch: Mock<CommandPaletteProps['onDispatch']>
let onAgent: Mock<CommandPaletteProps['onAgent']>
let onClose: Mock<CommandPaletteProps['onClose']>

beforeEach(() => {
  onDispatch = vi.fn<CommandPaletteProps['onDispatch']>(() => OK)
  onAgent = vi.fn<CommandPaletteProps['onAgent']>()
  onClose = vi.fn<CommandPaletteProps['onClose']>()
})

function ctx(focusedWindowId: string | null = null): CommandContext {
  return { workspace: desk, focusedWindowId }
}

function open(
  overrides: Partial<{
    open: boolean
    ctx: CommandContext
    initialRecents: readonly string[]
    dispatch: () => ToolResult
  }> = {},
): ReturnType<typeof render> {
  return render(
    <CommandPalette
      open={overrides.open ?? true}
      onClose={onClose}
      ctx={overrides.ctx ?? ctx()}
      onDispatch={overrides.dispatch ?? onDispatch}
      onAgent={onAgent}
      initialRecents={overrides.initialRecents ?? []}
    />,
  )
}

function type(value: string): void {
  fireEvent.change(screen.getByTestId('command-input'), { target: { value } })
}

function press(key: string): void {
  fireEvent.keyDown(screen.getByTestId('command-palette'), { key })
}

/* ------------------------------------------------------------------ shell */

describe('the palette (2.2)', () => {
  it('renders nothing while closed', () => {
    open({ open: false })
    expect(screen.queryByTestId('command-palette')).toBeNull()
  })

  it('takes focus when it opens', () => {
    open()
    expect(document.activeElement).toBe(screen.getByTestId('command-input'))
  })

  it('closes on Escape and on a click outside', () => {
    open()
    press('Escape')
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.mouseDown(screen.getByTestId('command-overlay'))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('does not close on a click on the surface itself', () => {
    open()
    fireEvent.mouseDown(screen.getByTestId('command-palette'))
    expect(onClose).not.toHaveBeenCalled()
  })
})

/* ----------------------------------------------------------------- speeds */

describe('the fast path', () => {
  it('puts the parsed line first and dispatches it on Enter', () => {
    open()
    type(`chart ${OTHER_SYMBOL.toLowerCase()} 4h`)

    const rows = screen.getAllByRole('option')
    expect(rows[0]).toBe(screen.getByTestId('command-row-__direct'))
    expect(rows[0]?.textContent).toMatch(/run$/)

    press('Enter')

    expect(onDispatch).toHaveBeenCalledWith<[ToolCall]>({
      name: 'create_window',
      input: { type: 'chart', config: { symbol: OTHER_SYMBOL, timeframe: '4h' } },
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onAgent).not.toHaveBeenCalled()
  })

  it('runs a registry row on click', () => {
    open()
    fireEvent.click(screen.getByTestId('command-row-window.create.chart'))

    expect(onDispatch).toHaveBeenCalledWith<[ToolCall]>({
      name: 'create_window',
      input: { type: 'chart' },
    })
    expect(onClose).toHaveBeenCalled()
  })

  it('shows the reason a recognised line has nothing to act on', () => {
    open()
    type('pin')

    expect(screen.getByTestId('command-blocked').textContent).toMatch(/focused/i)
    expect(screen.queryByTestId('command-row-__direct')).toBeNull()
  })

  // Failures are values, and this is the surface that reads one. Closing
  // on a refusal would leave the user with a desk that did not change and no
  // reason why.
  it('stays open and says so when the reducer refuses', () => {
    open({ ctx: ctx(desk.windows[1]!.id), dispatch: () => REFUSED })
    type('book 500')
    press('Enter')

    expect(screen.getByTestId('command-refusal').textContent).toBe(REFUSED.message)
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('the fall-through', () => {
  it('offers the agent the text exactly as typed', () => {
    open()
    type('make the chart bigger')

    const rows = screen.getAllByRole('option')
    expect(rows[rows.length - 1]).toBe(screen.getByTestId('command-row-__agent'))

    fireEvent.click(screen.getByTestId('command-row-__agent'))
    expect(onAgent).toHaveBeenCalledWith('make the chart bigger')
    expect(onDispatch).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('offers the agent even when nothing in the registry matches', () => {
    open()
    type('zzzz')

    const rows = screen.getAllByRole('option')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toBe(screen.getByTestId('command-row-__agent'))
  })

  it('offers no agent row for an empty query', () => {
    open()
    expect(screen.queryByTestId('command-row-__agent')).toBeNull()
  })
})

/* --------------------------------------------------------------- the list */

describe('the list', () => {
  // A word the grammar does not know, so what is on screen is the search and
  // nothing else — "tile" would parse, and its own row would sit above these.
  it('searches the registry, ranked', () => {
    open()
    type('rebalance')

    const rows = screen.getAllByRole('option')
    expect(rows[0]).toBe(screen.getByTestId('command-row-layout.arrange'))
    expect(rows[rows.length - 1]).toBe(screen.getByTestId('command-row-__agent'))
  })

  it('hides commands that have nothing to act on', () => {
    open()
    expect(screen.queryByTestId('command-row-focused.pin')).toBeNull()
    expect(screen.queryByTestId(`command-row-context.symbol.${desk.context.symbol}`)).toBeNull()

    open({ ctx: ctx(CHART_ID) })
    expect(screen.getAllByTestId('command-row-focused.pin').length).toBeGreaterThan(0)
  })

  it('walks with the arrow keys and wraps', () => {
    open()
    const rows = screen.getAllByRole('option')
    expect(rows[0]?.getAttribute('aria-selected')).toBe('true')

    press('ArrowDown')
    expect(screen.getAllByRole('option')[1]?.getAttribute('aria-selected')).toBe('true')

    press('ArrowUp')
    press('ArrowUp')
    const wrapped = screen.getAllByRole('option')
    expect(wrapped[wrapped.length - 1]?.getAttribute('aria-selected')).toBe('true')
  })

  it('names the highlighted row for a screen reader', () => {
    open()
    const id = screen.getAllByRole('option')[0]?.id
    expect(screen.getByTestId('command-input').getAttribute('aria-activedescendant')).toBe(id)
  })

  it('shows the hotkey a command is bound to', () => {
    open()
    const row = screen.getByTestId(`command-row-context.symbol.${OTHER_SYMBOL}`)
    expect(row.textContent).toMatch(/Ctrl\+\d$/)
  })

  it('offers the busiest markets at rest and finds the rest by typing', () => {
    // The palette holds no list of several hundred markets to filter. At rest
    // it shows the venue's busiest; anything past that is a search, and it is
    // the SAME row with the same id when it arrives.
    const { unmount } = open()
    expect(screen.queryByTestId(`command-row-context.symbol.${DEEP_MARKET}`)).toBeNull()
    unmount()

    open()
    // A PARTIAL ticker, and that is the case worth pinning rather than an
    // incidental one: `dog` is not a market, so the grammar makes no direct row
    // out of it and what answers is the registry row, looked up in the universe
    // by `searchSymbols`' prefix tier.
    type(DEEP_MARKET.slice(0, 3).toLowerCase())
    expect(screen.getByTestId(`command-row-context.symbol.${DEEP_MARKET}`)).toBeTruthy()
  })

  it('lets the typed line take over once it names the market exactly', () => {
    // Typing the whole ticker classifies as a command, and the direct row is
    // the SAME call — so the registry row is deduped away rather than sitting
    // one line under a row that does the identical thing ("the typed one
    // wins"). The action stays reachable; it is the duplicate that goes.
    open()
    type(DEEP_MARKET.toLowerCase())
    expect(screen.queryByTestId(`command-row-context.symbol.${DEEP_MARKET}`)).toBeNull()

    fireEvent.click(screen.getByTestId('command-row-__direct'))
    expect(onDispatch).toHaveBeenCalledWith({
      name: 'set_workspace_context',
      input: { symbol: DEEP_MARKET },
    })
  })

  it('offers no market row while the universe has not loaded', () => {
    setSymbolUniverse(null)
    try {
      open()
      expect(screen.queryByTestId(`command-row-context.symbol.${OTHER_SYMBOL}`)).toBeNull()
      // Every other group is unaffected — the palette is not empty, it is
      // missing the one group that depends on a fetch.
      expect(screen.getByTestId('command-row-layout.tile.grid')).toBeTruthy()
    } finally {
      setSymbolUniverse(UNIVERSE)
    }
  })

  it('puts recents at the top, under their own header', () => {
    open({ initialRecents: ['layout.tile.grid'] })

    const rows = screen.getAllByRole('option')
    expect(rows[0]).toBe(screen.getByTestId('command-row-layout.tile.grid'))
    expect(screen.getByText('Recent')).toBeTruthy()
  })

  it('remembers what was just run', () => {
    const view = open()
    fireEvent.click(screen.getByTestId('command-row-layout.tile.grid'))

    // Reopening is what the caller does; the palette resets its query and keeps
    // its recents.
    view.rerender(
      <CommandPalette
        open={false}
        onClose={onClose}
        ctx={ctx()}
        onDispatch={onDispatch}
        onAgent={onAgent}
      />,
    )
    view.rerender(
      <CommandPalette
        open
        onClose={onClose}
        ctx={ctx()}
        onDispatch={onDispatch}
        onAgent={onAgent}
      />,
    )

    expect(screen.getAllByRole('option')[0]).toBe(
      screen.getByTestId('command-row-layout.tile.grid'),
    )
  })

  it('clears the query between openings', () => {
    const view = open()
    type('tile')

    view.rerender(
      <CommandPalette
        open={false}
        onClose={onClose}
        ctx={ctx()}
        onDispatch={onDispatch}
        onAgent={onAgent}
      />,
    )
    view.rerender(
      <CommandPalette
        open
        onClose={onClose}
        ctx={ctx()}
        onDispatch={onDispatch}
        onAgent={onAgent}
      />,
    )

    expect(screen.getByTestId('command-input').getAttribute('value')).toBe('')
  })

  // Two ways to say one thing, one line apart, is a list that reads as a bug.
  it('drops the registry row the typed line already covers', () => {
    open()
    type('tile grid')

    expect(screen.queryByTestId('command-row-layout.tile.grid')).toBeNull()
    expect(screen.getByTestId('command-row-__direct').textContent).toMatch(/grid/i)
  })
})
