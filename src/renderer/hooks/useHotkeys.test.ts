import { afterAll, beforeAll, describe, expect, it, vi, type Mock } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { TIMEFRAMES } from '@shared/primitives'
import { setSymbolUniverse } from '@shared/symbol-universe'
import { setWorkspaceContext } from '@shared/workspace'
import type { ToolCall } from '@shared/workspace'
import { boundCommands } from '@shared/workspace/commands'
import type { CommandContext } from '@shared/workspace/commands'
import { workspaceWith } from '@shared/workspace/test-support'
import { chordOf, resolveHotkey, stepTimeframeCall, useHotkeys } from './useHotkeys'
import type { HotkeyBindings, KeyLike } from './useHotkeys'

const desk = workspaceWith({ type: 'chart' }, { type: 'orderbook' })
const CHART_ID = desk.windows[0]!.id

/**
 * The venue listing, busiest first — which is what `Ctrl+1..9` now mean.
 *
 * The desk starts on BTC, so BTC is `Ctrl+1` and the "nothing to do" case, and
 * ETH is `Ctrl+2` and the case that dispatches. Installed for the file, because
 * a digit chord is bound to nothing at all while the universe is null and every
 * case below would then be asserting the cold-start path.
 */
const UNIVERSE = ['BTC', 'ETH', 'SOL', 'HYPE', 'SUI']

beforeAll(() => setSymbolUniverse(UNIVERSE))
afterAll(() => setSymbolUniverse(null))

function ctx(focusedWindowId: string | null = null): CommandContext {
  return { workspace: desk, focusedWindowId }
}

/** A keystroke, spelled the way the browser spells it. Defaults are "no
 *  modifiers", so each case names only what it is about. */
function key(init: Partial<KeyLike> & { code: string }): KeyLike {
  return { key: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...init }
}

/** The reverse of `chordOf` — a chord string back into the event that produces
 *  it. Used to walk the registry's own bindings. */
function eventFor(chord: string): KeyLike {
  const parts = chord.split('+')
  const name = parts[parts.length - 1]!
  return key({
    code: /^\d$/.test(name) ? `Digit${name}` : `Key${name}`,
    // A shifted digit reports a punctuation `key`; nothing here may read it.
    key: /^\d$/.test(name) ? name : name.toLowerCase(),
    ctrlKey: parts.includes('Ctrl'),
    shiftKey: parts.includes('Shift'),
  })
}

const IDLE = { paletteOpen: false, helpOpen: false, typing: false }

/* ----------------------------------------------------------------- chords */

describe('chordOf', () => {
  it('spells a chord the way the registry does', () => {
    expect(chordOf(key({ code: 'Digit1', ctrlKey: true }))).toBe('Ctrl+1')
    expect(chordOf(key({ code: 'Digit4', ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+4')
    expect(chordOf(key({ code: 'KeyP' }))).toBe('P')
  })

  // The reason `code` is read rather than `key`: Ctrl+Shift+1 arrives as '!'.
  it('ignores what the key reports itself as', () => {
    expect(chordOf(key({ code: 'Digit1', key: '!', ctrlKey: true, shiftKey: true }))).toBe(
      'Ctrl+Shift+1',
    )
  })

  it('treats Cmd as Ctrl', () => {
    expect(chordOf(key({ code: 'Digit2', metaKey: true }))).toBe('Ctrl+2')
  })

  // Alt is the drag-anywhere modifier; a chord that used it would flip the desk
  // into grab-anywhere mode while held.
  it('refuses anything with Alt', () => {
    expect(chordOf(key({ code: 'Digit1', ctrlKey: true, altKey: true }))).toBeNull()
    expect(chordOf(key({ code: 'KeyP', altKey: true }))).toBeNull()
  })

  it('refuses keys that are not a digit or a letter', () => {
    expect(chordOf(key({ code: 'Semicolon', ctrlKey: true }))).toBeNull()
    expect(chordOf(key({ code: 'Digit0', ctrlKey: true }))).toBeNull()
  })
})

/* ---------------------------------------------------------------- resolve */

describe('resolveHotkey', () => {
  it('opens the palette on Ctrl+K and focuses the composer on Ctrl+Enter', () => {
    expect(resolveHotkey(key({ code: 'KeyK', key: 'k', ctrlKey: true }), IDLE).kind).toBe(
      'open-palette',
    )
    expect(resolveHotkey(key({ code: 'Enter', key: 'Enter', ctrlKey: true }), IDLE).kind).toBe(
      'focus-composer',
    )
  })

  it('sends Escape to the palette when it is open and to the turn when it is not', () => {
    const escape = key({ code: 'Escape', key: 'Escape' })
    expect(resolveHotkey(escape, { paletteOpen: true, helpOpen: false, typing: false }).kind).toBe(
      'close-palette',
    )
    expect(resolveHotkey(escape, IDLE).kind).toBe('cancel-turn')
  })

  it('resolves every chord the registry declares back to its own command', () => {
    // `boundCommands` and not a filter over `COMMANDS`: the digit chords live on
    // the dynamic market rows now, and filtering the fixed registry would leave
    // nine chords claimed by the listener and asserted by nobody.
    const bound = boundCommands()
    expect(bound.length).toBeGreaterThan(0)

    for (const command of bound) {
      const action = resolveHotkey(eventFor(command.hotkey), IDLE)
      expect(action.kind, command.hotkey).toBe('command')
      if (action.kind !== 'command') continue
      expect(action.command.id).toBe(command.id)
    }
  })

  it('steps the timeframe on the bracket keys', () => {
    expect(resolveHotkey(key({ code: 'BracketLeft', key: '[' }), IDLE)).toEqual({
      kind: 'step-timeframe',
      delta: -1,
    })
    expect(resolveHotkey(key({ code: 'BracketRight', key: ']' }), IDLE)).toEqual({
      kind: 'step-timeframe',
      delta: 1,
    })
  })

  // The guard that keeps the composer usable: a bare letter in a text field is
  // a letter. A Ctrl chord is not, which is what lets Ctrl+K open the palette
  // from inside the instruction box.
  it('suppresses bare keys while typing but not Ctrl chords', () => {
    const typing = { paletteOpen: false, helpOpen: false, typing: true }
    expect(resolveHotkey(key({ code: 'KeyP', key: 'p' }), typing).kind).toBe('none')
    expect(resolveHotkey(key({ code: 'BracketLeft', key: '[' }), typing).kind).toBe('none')
    expect(resolveHotkey(key({ code: 'KeyK', key: 'k', ctrlKey: true }), typing).kind).toBe(
      'open-palette',
    )
    expect(resolveHotkey(key({ code: 'Digit2', ctrlKey: true }), typing).kind).toBe('command')
  })

  it('ignores anything held with Alt', () => {
    expect(resolveHotkey(key({ code: 'KeyK', key: 'k', ctrlKey: true, altKey: true }), IDLE).kind).toBe(
      'none',
    )
    expect(resolveHotkey(key({ code: 'KeyP', key: 'p', altKey: true }), IDLE).kind).toBe('none')
  })

  it('ignores an unbound key', () => {
    expect(resolveHotkey(key({ code: 'KeyZ', key: 'z' }), IDLE).kind).toBe('none')
  })
})

/* ------------------------------------------------------------- timeframes */

describe('stepTimeframeCall', () => {
  it('moves one step along the ordered list', () => {
    const at = TIMEFRAMES.indexOf(desk.context.timeframe)
    expect(stepTimeframeCall(ctx(), 1)).toEqual({
      name: 'set_workspace_context',
      input: { timeframe: TIMEFRAMES[at + 1] },
    })
    expect(stepTimeframeCall(ctx(), -1)).toEqual({
      name: 'set_workspace_context',
      input: { timeframe: TIMEFRAMES[at - 1] },
    })
  })

  // No wrapping: `]` off the end of the longest timeframe landing back on the
  // shortest is a jump the hand did not ask for.
  it('stops at both ends rather than wrapping', () => {
    const longest = setWorkspaceContext(
      desk,
      { timeframe: TIMEFRAMES[TIMEFRAMES.length - 1]! },
      { createdBy: 'user' },
    ).workspace
    const shortest = setWorkspaceContext(desk, { timeframe: TIMEFRAMES[0]! }, { createdBy: 'user' })
      .workspace

    expect(stepTimeframeCall({ workspace: longest, focusedWindowId: null }, 1)).toBeNull()
    expect(stepTimeframeCall({ workspace: shortest, focusedWindowId: null }, -1)).toBeNull()
  })
})

/* ------------------------------------------------------------------ hook */

interface Harness {
  dispatch: Mock<HotkeyBindings['dispatch']>
  onOpenPalette: Mock<HotkeyBindings['onOpenPalette']>
  onClosePalette: Mock<HotkeyBindings['onClosePalette']>
  onOpenHelp: Mock<HotkeyBindings['onOpenHelp']>
  onCloseHelp: Mock<HotkeyBindings['onCloseHelp']>
  onCancelTurn: Mock<HotkeyBindings['onCancelTurn']>
  onFocusComposer: Mock<HotkeyBindings['onFocusComposer']>
}

function mount(
  overrides: Partial<{
    ctx: CommandContext
    paletteOpen: boolean
    helpOpen: boolean
    enabled: boolean
  }> = {},
): Harness {
  const spies: Harness = {
    dispatch: vi.fn(),
    onOpenPalette: vi.fn(),
    onClosePalette: vi.fn(),
    onOpenHelp: vi.fn(),
    onCloseHelp: vi.fn(),
    onCancelTurn: vi.fn(),
    onFocusComposer: vi.fn(),
  }

  renderHook(() =>
    useHotkeys({
      ctx: overrides.ctx ?? ctx(),
      paletteOpen: overrides.paletteOpen ?? false,
      helpOpen: overrides.helpOpen ?? false,
      enabled: overrides.enabled ?? true,
      ...spies,
    }),
  )

  return spies
}

/** Dispatch a real keydown at the window and report whether it was swallowed. */
function press(init: KeyboardEventInit): boolean {
  const event = new KeyboardEvent('keydown', { ...init, cancelable: true, bubbles: true })
  act(() => {
    window.dispatchEvent(event)
  })
  return event.defaultPrevented
}

describe('useHotkeys', () => {
  it('dispatches the call a bound command compiles to', () => {
    const other = UNIVERSE.findIndex((symbol) => symbol !== desk.context.symbol)
    const spies = mount()

    const swallowed = press({ code: `Digit${other + 1}`, ctrlKey: true })

    expect(swallowed).toBe(true)
    expect(spies.dispatch).toHaveBeenCalledWith<[ToolCall]>({
      name: 'set_workspace_context',
      input: { symbol: UNIVERSE[other] },
    })
  })

  // The binding follows the venue's ranking rather than an alphabet, so a
  // universe in a different order moves which market a digit reaches. This is
  // the property `docs/design/symbol-universe.md`, section 6 chose deliberately.
  it('follows the venue order when the venue reorders', () => {
    setSymbolUniverse(['SOL', 'BTC', 'ETH'])
    try {
      const spies = mount()
      expect(press({ code: 'Digit1', ctrlKey: true })).toBe(true)
      expect(spies.dispatch).toHaveBeenCalledWith<[ToolCall]>({
        name: 'set_workspace_context',
        input: { symbol: 'SOL' },
      })
    } finally {
      setSymbolUniverse(UNIVERSE)
    }
  })

  it('claims no digit while the universe has not loaded', () => {
    setSymbolUniverse(null)
    try {
      const spies = mount()
      // Not swallowed: an unclaimed chord belongs to the browser, and claiming
      // one we cannot act on would break the tab switcher for nothing.
      expect(press({ code: 'Digit1', ctrlKey: true })).toBe(false)
      expect(spies.dispatch).not.toHaveBeenCalled()
    } finally {
      setSymbolUniverse(UNIVERSE)
    }
  })

  // Half-claiming a key is worse than not claiming it: Ctrl+1 on a desk already
  // showing that symbol has nothing to do, and must still not reach the
  // browser's tab switcher.
  it('swallows a claimed chord even when the command has nothing to do', () => {
    const at = UNIVERSE.indexOf(desk.context.symbol)
    const spies = mount()

    expect(press({ code: `Digit${at + 1}`, ctrlKey: true })).toBe(true)
    expect(spies.dispatch).not.toHaveBeenCalled()
  })

  it('pins the focused window on P, and does nothing without one', () => {
    const focused = mount({ ctx: ctx(CHART_ID) })
    press({ code: 'KeyP', key: 'p' })
    expect(focused.dispatch).toHaveBeenCalledWith<[ToolCall]>({
      name: 'set_window_context_binding',
      input: { windowId: CHART_ID, symbol: desk.context.symbol },
    })

    const loose = mount()
    press({ code: 'KeyP', key: 'p' })
    expect(loose.dispatch).not.toHaveBeenCalled()
  })

  it('steps the timeframe on the brackets', () => {
    const at = TIMEFRAMES.indexOf(desk.context.timeframe)
    const spies = mount()

    press({ code: 'BracketRight', key: ']' })
    expect(spies.dispatch).toHaveBeenCalledWith<[ToolCall]>({
      name: 'set_workspace_context',
      input: { timeframe: TIMEFRAMES[at + 1] },
    })
  })

  it('routes the three app-level keys to their callbacks', () => {
    const closed = mount()
    press({ code: 'KeyK', key: 'k', ctrlKey: true })
    press({ code: 'Enter', key: 'Enter', ctrlKey: true })
    press({ code: 'Escape', key: 'Escape' })

    expect(closed.onOpenPalette).toHaveBeenCalledTimes(1)
    expect(closed.onFocusComposer).toHaveBeenCalledTimes(1)
    expect(closed.onCancelTurn).toHaveBeenCalledTimes(1)
    expect(closed.onClosePalette).not.toHaveBeenCalled()

    const open = mount({ paletteOpen: true })
    press({ code: 'Escape', key: 'Escape' })
    expect(open.onClosePalette).toHaveBeenCalledTimes(1)
    expect(open.onCancelTurn).not.toHaveBeenCalled()
  })

  it('does nothing at all while disabled', () => {
    const spies = mount({ enabled: false })
    expect(press({ code: 'KeyK', key: 'k', ctrlKey: true })).toBe(false)
    expect(spies.onOpenPalette).not.toHaveBeenCalled()
  })

  it('stops listening when it unmounts', () => {
    const spies: Harness = {
      dispatch: vi.fn(),
      onOpenPalette: vi.fn(),
      onClosePalette: vi.fn(),
      onOpenHelp: vi.fn(),
      onCloseHelp: vi.fn(),
      onCancelTurn: vi.fn(),
      onFocusComposer: vi.fn(),
    }
    const { unmount } = renderHook(() =>
      useHotkeys({ ctx: ctx(), paletteOpen: false, helpOpen: false, ...spies }),
    )

    unmount()
    press({ code: 'KeyK', key: 'k', ctrlKey: true })
    expect(spies.onOpenPalette).not.toHaveBeenCalled()
  })
})

/* --------------------------------------------------------------- the sheet */

/* `?` is matched on the CHARACTER rather than a chord because it
   is Shift+/ on a US layout and its own key elsewhere — the binding is the
   glyph, wherever that lives. */
describe('the ? overlay', () => {
  it('opens on the glyph and closes on it again', () => {
    expect(resolveHotkey(key({ key: '?', code: 'Slash', shiftKey: true }), IDLE).kind).toBe(
      'open-help',
    )
    expect(
      resolveHotkey(key({ key: '?', code: 'Slash', shiftKey: true }), {
        ...IDLE,
        helpOpen: true,
      }).kind,
    ).toBe('close-help')
  })

  it('is a letter inside a text field', () => {
    expect(
      resolveHotkey(key({ key: '?', code: 'Slash', shiftKey: true }), {
        ...IDLE,
        typing: true,
      }).kind,
    ).toBe('none')
  })

  /* Escape unwinds what is on top, innermost first. An Escape that stopped a
     running turn because a help sheet happened to be open would be the worst
     kind of surprise — the one that costs twenty seconds of work. */
  it('takes Escape before the turn does, and after the palette', () => {
    const escape = key({ key: 'Escape', code: 'Escape' })
    expect(resolveHotkey(escape, { paletteOpen: true, helpOpen: true, typing: false }).kind).toBe(
      'close-palette',
    )
    expect(resolveHotkey(escape, { paletteOpen: false, helpOpen: true, typing: false }).kind).toBe(
      'close-help',
    )
    expect(resolveHotkey(escape, IDLE).kind).toBe('cancel-turn')
  })

  it('is claimed and swallowed at the window', () => {
    const spies = mount()
    expect(press({ key: '?', code: 'Slash', shiftKey: true })).toBe(true)
    expect(spies.onOpenHelp).toHaveBeenCalled()

    const open = mount({ helpOpen: true })
    press({ key: 'Escape', code: 'Escape' })
    expect(open.onCloseHelp).toHaveBeenCalled()
    expect(open.onCancelTurn).not.toHaveBeenCalled()
  })
})
