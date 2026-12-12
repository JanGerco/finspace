// The fixture stamp.
//
// This is the one test in the suite whose subject is HONESTY rather than
// behaviour, so it is worth saying what it is guarding. The app can be pointed
// at a synthetic venue, and in development it is by default. A window of
// invented prices that is indistinguishable from a window of real ones is the
// most harmful thing FinSpace can put on screen — worse than a broken window,
// because a broken window announces itself. These assertions are what stop the
// mark being lost to a refactor of the header.

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { FINANCIAL_WINDOW_TYPES, resolveWindowContext } from '@shared/workspace'
import type {
  CreateWindowInput,
  FinancialWindow,
  FinancialWindowType,
} from '@shared/workspace'
import { derivativesModeSchema, WINDOW_CONFIG_PATCH_SCHEMAS } from '@shared/workspace/schemas'
import { workspaceWith } from '@shared/workspace/test-support'
import { resetMarketStore, useMarketStore } from '../../stores/marketStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { WindowFrame } from './WindowFrame'

// Through the reducer, not as a literal — a hand-built window is a shape the
// real code would refuse to produce, and the first thing it drops is whatever
// field the header happens to read next.
const WORKSPACE = workspaceWith({ type: 'chart' })
const WINDOW = WORKSPACE.windows[0]!

function renderFrame(options: { highlighted?: boolean } = {}): void {
  render(
    <WindowFrame
      window={WINDOW}
      resolved={resolveWindowContext(WINDOW, WORKSPACE)}
      pinned={false}
      highlighted={options.highlighted ?? false}
      onClose={() => undefined}
    >
      <div>body</div>
    </WindowFrame>,
  )
}

afterEach(() => {
  cleanup()
  resetMarketStore()
})

describe('the fixture stamp', () => {
  it('marks a window whose numbers are synthetic', () => {
    useMarketStore.setState({ source: 'fixture' })
    renderFrame()

    const mark = screen.getByTestId('window-sim')
    // The tooltip is part of the disclosure, not a nicety: "sim" alone is three
    // letters a trader has to already know the meaning of.
    expect(mark.getAttribute('title')).toMatch(/nothing in this window is real/i)
  })

  it('says nothing when the numbers are real', () => {
    useMarketStore.setState({ source: 'live' })
    renderFrame()
    expect(screen.queryByTestId('window-sim')).toBeNull()
  })

  it('stays silent until main has actually answered', () => {
    // Null is not "live". Claiming a venue before being told is the same lie in
    // the other direction, and it is the one a slow first frame would tell.
    useMarketStore.setState({ source: null })
    renderFrame()
    expect(screen.queryByTestId('window-sim')).toBeNull()
  })

  it('sits in the header, so a scrolled body cannot hide it', () => {
    // A window bound to a long table scrolls its body. A disclosure that lives
    // with the numbers scrolls away from them; this one is pinned to the chrome.
    useMarketStore.setState({ source: 'fixture' })
    renderFrame()

    const header = screen.getByTestId(`window-head-${WINDOW.id}`)
    expect(header.contains(screen.getByTestId('window-sim'))).toBe(true)
  })

  it('precedes the title, so it qualifies what follows it', () => {
    useMarketStore.setState({ source: 'fixture' })
    renderFrame()

    const header = screen.getByTestId(`window-head-${WINDOW.id}`)
    const mark = screen.getByTestId('window-sim')
    const title = header.querySelector('.win-title')!
    // DOCUMENT_POSITION_FOLLOWING: the title comes after the mark.
    expect(mark.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

// The flash.
//
// One class name is the entire contract between the store's `highlighted` set
// and the `win-flash` keyframe in index.css. Nothing else connects them, and a
// rename on either side is silent: the store keeps its timers, the stylesheet
// keeps its animation, and no window ever lights up. The store's own tests
// cannot see this — they assert a set of ids.
describe('the create flash', () => {
  it('wears the class the keyframe is named for while it is highlighted', () => {
    renderFrame({ highlighted: true })
    expect(screen.getByTestId(`window-${WINDOW.id}`).classList.contains('win-flash')).toBe(true)
  })

  it('and not otherwise', () => {
    renderFrame()
    expect(screen.getByTestId(`window-${WINDOW.id}`).classList.contains('win-flash')).toBe(false)
  })
})

// The third chip (KNOWN-ISSUES 5).
//
// The hole this closes is a PARITY hole, not a missing feature: `configure_window`
// could set order-book depth, derivatives mode, tape length and the positions
// table's scope, and no hand could. So the first test below is the one that
// matters — it derives what the agent can set straight from the patch schemas
// and requires a control for each, which means a seventh field added to a config
// fails here rather than quietly becoming agent-only.

/** The window under test, with the store holding the same desk — the chip
 *  reaches the store to configure, so the two must be looking at one desk. */
function renderWindowOf(spec: CreateWindowInput): FinancialWindow {
  const workspace = workspaceWith(spec)
  useWorkspaceStore.getState().replaceWorkspace(workspace)
  const window = workspace.windows[0]!
  render(
    <WindowFrame
      window={window}
      resolved={resolveWindowContext(window, workspace)}
      pinned={false}
      highlighted={false}
      onClose={() => undefined}
    >
      <div>body</div>
    </WindowFrame>,
  )
  return window
}

/** What the agent can change about a window of this type, minus the two fields
 *  the symbol and timeframe chips already own. Read off the patch schemas
 *  directly rather than off the component, so the two derivations are
 *  independent and a drift between them is a failure. */
function agentSettableFields(type: FinancialWindowType): string[] {
  return Object.keys(WINDOW_CONFIG_PATCH_SCHEMAS[type].shape).filter(
    (key) => key !== 'symbol' && key !== 'timeframe',
  )
}

function optionValues(testId: string): string[] {
  return Array.from(
    screen.getByTestId(testId + '-menu').querySelectorAll('[role="menuitemradio"]'),
  ).map((item) => (item.getAttribute('data-testid') ?? '').replace(testId + '-option-', ''))
}

describe('per-type configuration is reachable by hand', () => {
  it('gives every field the agent can configure a control in the header', () => {
    for (const type of FINANCIAL_WINDOW_TYPES) {
      const window = renderWindowOf({ type })
      for (const key of agentSettableFields(type)) {
        expect(
          screen.queryByTestId(`window-config-${window.id}-${key}`),
          `${type}.${key} is settable by the agent and has no chip`,
        ).toBeTruthy()
      }
      cleanup()
    }
  })

  it('shows no chip at all on a type whose config is already covered', () => {
    // chart and market-stats carry symbol and timeframe and nothing else, and
    // both of those have their own chip. An empty menu would be worse than no
    // menu: it promises a choice that does not exist.
    for (const type of ['chart', 'market-stats'] as const) {
      expect(agentSettableFields(type)).toEqual([])
      const window = renderWindowOf({ type })
      const header = screen.getByTestId(`window-head-${window.id}`)
      expect(header.querySelectorAll('[data-testid^="window-config-"]').length).toBe(0)
      cleanup()
    }
  })
})

// The four fields KNOWN-ISSUES 5 names, one test each, each driven through the
// chip and asserted on the workspace the store holds — so what passes here is
// "a hand can set this", not "a control exists".
describe('the four agent-only fields, by hand', () => {
  function choose(testId: string, value: string): void {
    fireEvent.click(screen.getByTestId(testId))
    fireEvent.click(screen.getByTestId(testId + '-option-' + value))
  }

  function configOf(windowId: string): Record<string, unknown> {
    const window = useWorkspaceStore
      .getState()
      .workspace.windows.find((w) => w.id === windowId)
    return (window?.config ?? {}) as Record<string, unknown>
  }

  it('sets order-book depth', () => {
    const window = renderWindowOf({ type: 'orderbook' })
    expect(configOf(window.id).depth).toBe(20)

    choose(`window-config-${window.id}-depth`, '50')
    expect(configOf(window.id).depth).toBe(50)
  })

  it('sets derivatives mode', () => {
    const window = renderWindowOf({ type: 'derivatives' })
    expect(configOf(window.id).mode).toBe('summary')

    choose(`window-config-${window.id}-mode`, 'open-interest')
    expect(configOf(window.id).mode).toBe('open-interest')
  })

  it('sets the tape length', () => {
    const window = renderWindowOf({ type: 'trades' })
    expect(configOf(window.id).limit).toBe(50)

    choose(`window-config-${window.id}-limit`, '100')
    expect(configOf(window.id).limit).toBe(100)
  })

  it('narrows the positions table to the desk symbol, and widens it again', () => {
    const window = renderWindowOf({ type: 'positions' })
    expect(configOf(window.id).followsWorkspaceSymbol).toBe(true)

    // The boolean round trip, both ways: a chip that can only turn a flag off
    // is half a control, and this is the one field where the default is `true`.
    choose(`window-config-${window.id}-followsWorkspaceSymbol`, 'false')
    expect(configOf(window.id).followsWorkspaceSymbol).toBe(false)

    choose(`window-config-${window.id}-followsWorkspaceSymbol`, 'true')
    expect(configOf(window.id).followsWorkspaceSymbol).toBe(true)
  })
})

describe('the menu is generated from the schema, not written beside it', () => {
  it('offers only values the field would accept, per field', () => {
    // depth maxes at 100 and limit at 200, in schemas.ts. The two menus are
    // built by the same code from the same ladder, so the only thing that can
    // make them differ is the bound — which is the property under test.
    const book = renderWindowOf({ type: 'orderbook' })
    fireEvent.click(screen.getByTestId(`window-config-${book.id}-depth`))
    const depths = optionValues(`window-config-${book.id}-depth`).map(Number)
    expect(depths.every((value) => value >= 1 && value <= 100)).toBe(true)
    expect(depths).toContain(100)
    expect(depths).not.toContain(200)
    cleanup()

    const tape = renderWindowOf({ type: 'trades' })
    fireEvent.click(screen.getByTestId(`window-config-${tape.id}-limit`))
    expect(optionValues(`window-config-${tape.id}-limit`).map(Number)).toContain(200)
  })

  it('offers exactly the enum the schema declares', () => {
    const window = renderWindowOf({ type: 'derivatives' })
    fireEvent.click(screen.getByTestId(`window-config-${window.id}-mode`))
    expect(optionValues(`window-config-${window.id}-mode`).sort()).toEqual(
      [...derivativesModeSchema.options].sort(),
    )
  })

  it('marks the value the window is actually on, even one no menu offers', () => {
    // The agent can call configure_window with any depth the schema accepts,
    // and 37 is not on the ladder. A menu that marked nothing would tell the
    // user their book is on none of these, which is false.
    const window = renderWindowOf({ type: 'orderbook', config: { depth: 37 } })
    const testId = `window-config-${window.id}-depth`

    expect(screen.getByTestId(testId).textContent).toContain('37')
    fireEvent.click(screen.getByTestId(testId))
    expect(screen.getByTestId(testId + '-option-37').getAttribute('aria-checked')).toBe('true')
    // Sorted in, not appended: 37 belongs between 20 and 50.
    expect(optionValues(testId).map(Number)).toEqual([5, 10, 20, 37, 50, 100])
  })

  it('names the field beside the value, so the header is readable', () => {
    // "20" alone in a row that already holds "BTC" and "15m" is a number with
    // no noun. The tag is what makes the chip legible without opening it.
    const window = renderWindowOf({ type: 'orderbook' })
    const chip = screen.getByTestId(`window-config-${window.id}-depth`)
    expect(chip.textContent).toContain('depth')
    expect(chip.textContent).toContain('20')
    expect(chip.getAttribute('aria-haspopup')).toBe('menu')
  })
})

/* ── The focused window ────────────────────────────────────────────────────
   `P`, `close` and every `focused.*` command need a notion of the window the
   keyboard is acting on, and this frame is where a person says which one.

   Pointer-down rather than click, and on the FRAME rather than the header:
   clicking anywhere in a window is how somebody says "this one", including in
   the middle of the chart they are reading, and the focus has to be set before
   the gesture it begins so that grabbing a window to drag it also makes it the
   window the keyboard acts on.                                              */
describe('the focused window', () => {
  it('reports a pointer landing anywhere in the frame', () => {
    const picked: string[] = []
    render(
      <WindowFrame
        window={WINDOW}
        resolved={resolveWindowContext(WINDOW, WORKSPACE)}
        pinned={false}
        highlighted={false}
        onClose={() => undefined}
        onFocus={() => picked.push(WINDOW.id)}
      >
        <div data-testid="body-content">body</div>
      </WindowFrame>,
    )

    fireEvent.pointerDown(screen.getByTestId('body-content'))
    fireEvent.pointerDown(screen.getByTestId(`window-head-${WINDOW.id}`))

    expect(picked).toEqual([WINDOW.id, WINDOW.id])
  })

  it('wears the active-window border, and says so in the DOM', () => {
    render(
      <WindowFrame
        window={WINDOW}
        resolved={resolveWindowContext(WINDOW, WORKSPACE)}
        pinned={false}
        highlighted={false}
        focused
        onClose={() => undefined}
      >
        <div>body</div>
      </WindowFrame>,
    )

    const frame = screen.getByTestId(`window-${WINDOW.id}`)
    expect(frame.getAttribute('data-focused')).toBe('true')
    // `--border-strong` is already this app's vocabulary for an active window:
    // it is what `.win:hover` uses, so focus says what the pointer says and
    // keeps saying it after the pointer leaves.
    expect(frame.className).toContain('border-[rgb(var(--border-strong))]')
  })

  it('says nothing when it is not the focused one', () => {
    renderFrame()
    expect(screen.getByTestId(`window-${WINDOW.id}`).hasAttribute('data-focused')).toBe(false)
  })
})
