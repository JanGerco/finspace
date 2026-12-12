// The one-action-layer test: human actions and agent actions must be the same mutation.
//
// This is the requirement most at risk of quietly rotting — nothing stops a
// future contributor adding a setState in a component. These tests assert the
// property directly: drive the store both ways and require identical state.

import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyToolCall,
  availableCommands,
  createWorkspace,
  GRID_COLS,
  GRID_VIEWPORT_ROWS,
  resolveWindowContext,
} from '@shared/workspace'
import type { CreateWindowInput, ToolCall, Workspace } from '@shared/workspace'
import { HIGHLIGHT_MS, useWorkspaceStore } from './workspaceStore'
import { asSymbol } from '@shared/primitives'

const store = () => useWorkspaceStore.getState()

/** Fake timers freeze the clock, and `createWorkspace` mints `ws_${now}` — so
 *  every desk in this file has to say which desk it is, or they are all one. */
let deskSeq = 0

/** A desk with a workspace-following chart and an ETH-pinned chart. */
function seed(): Workspace {
  deskSeq += 1
  useWorkspaceStore
    .getState()
    .replaceWorkspace(createWorkspace({ id: `ws_seed_${deskSeq}`, name: 'test' }))
  store().createWindow({ type: 'chart', title: 'Follower' })
  store().createWindow({
    type: 'chart',
    title: 'Pinned ETH',
    contextBinding: { symbol: asSymbol('ETH') },
  })
  return store().workspace
}

beforeEach(() => {
  // Fake timers for the whole file: the flash expires on one, and a store-level
  // timer that outlives its test would land in the next one.
  vi.useFakeTimers()
  seed()
  // Seeding puts two windows on the desk, so seeding FLASHES. Run the clock out
  // so every test below starts from a desk that is not already mid-flash.
  vi.advanceTimersByTime(HIGHLIGHT_MS)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('one action layer', () => {
  it('a user drag and an agent move_window produce identical state', () => {
    const [first] = store().workspace.windows

    store().moveWindow(first.id, 3, 2)
    const viaUser = store().workspace.windows.find((w) => w.id === first.id)?.position

    // Reset and do the same thing through the agent's entry point.
    seed()
    const [again] = store().workspace.windows
    store().applyAgentCall({ name: 'move_window', input: { windowId: again.id, x: 3, y: 2 } })
    const viaAgent = store().workspace.windows.find((w) => w.id === again.id)?.position

    expect(viaUser).toEqual(viaAgent)
  })

  it('records who created a window, without changing the outcome', () => {
    const created = store().workspace.windows
    expect(created.every((w) => w.createdBy === 'user')).toBe(true)

    store().applyAgentCall({ name: 'create_window', input: { type: 'orderbook' } })
    const agentWindow = store().workspace.windows.at(-1)
    expect(agentWindow?.createdBy).toBe('agent')
  })
})

describe('context binding through the store (Scenario D)', () => {
  it('moves followers to SOL and leaves the pinned ETH chart alone', () => {
    store().setWorkspaceContext({ symbol: asSymbol('SOL') })

    const ws = store().workspace
    const resolved = ws.windows.map((w) => resolveWindowContext(w, ws).symbol)

    // Follower -> SOL, pinned -> still ETH. This is the demo moment.
    expect(resolved).toEqual(['SOL', 'ETH'])
  })
})

describe('failures surface instead of corrupting state', () => {
  it('keeps the workspace unchanged and reports the error', () => {
    const before = store().workspace

    store().moveWindow('win_does_not_exist', 0, 0)

    expect(store().workspace).toBe(before)
    expect(store().lastResult).toMatchObject({ ok: false, error: 'WINDOW_NOT_FOUND' })
  })

  it('returns the structured failure to the agent so it can correct itself', () => {
    const result = store().applyAgentCall({
      name: 'resize_window',
      input: { windowId: 'win_nope', w: 4, h: 4 },
    })
    expect(result.ok).toBe(false)
  })

  /* Cross-track note N1, asserted where the user actually meets it. The grid
     calls resizeWindow from onResizeStop unconditionally, and that fires on a
     grab-and-release that changed nothing; `lastResult` is on screen now, so a
     failure here is a sentence written for a model shown to a person. The
     store passes `asUser`, so the reducer stays quiet. */
  it('a corner grabbed and released at the same size announces nothing', () => {
    const window = store().workspace.windows[0]
    const { w, h } = window.position

    store().resizeWindow(window.id, w, h)

    expect(store().lastResult).toMatchObject({ ok: true })
    expect(store().highlighted).toEqual([])
  })

  // And the refusal the human path must not have cost: same no-op, agent door.
  it('but the agent asking for the size it already has is still refused', () => {
    const window = store().workspace.windows[0]
    const { w, h } = window.position

    const result = store().applyAgentCall({
      name: 'resize_window',
      input: { windowId: window.id, w, h },
    })

    expect(result).toMatchObject({ ok: false, error: 'INVALID_ARGUMENTS' })
  })
})

/* ----------------------------------------------------------------- the flash */

/** Add a window by hand and return ITS id — not `windows.at(-1)`, which the
 *  re-tile is free to reorder. */
function addByHand(input: CreateWindowInput): string {
  const before = new Set(store().workspace.windows.map((w) => w.id))
  store().createWindow(input)
  const added = store().workspace.windows.find((w) => !before.has(w.id))
  if (!added) throw new Error('createWindow added nothing')
  return added.id
}

/**
 * Main's half of a turn, played back into the renderer.
 *
 * A live agent call never touches `applyAgentCall`: `loop.ts` applies it in the
 * main process and emits the whole desk, which `agentStore.ingest` hands to
 * `replaceWorkspace`. So a test that drives `applyAgentCall` is not testing the
 * path the agent uses — this one is. Returns the ids the reducer says it
 * touched, which is what the renderer must reconstruct without being told.
 */
function agentCall(call: ToolCall): string[] {
  const outcome = applyToolCall(store().workspace, call)
  store().replaceWorkspace(outcome.workspace)
  return outcome.result.ok ? outcome.result.windowIds : []
}

describe('highlight', () => {
  it('marks the windows a mutation touched', () => {
    const [first] = store().workspace.windows
    store().moveWindow(first.id, 1, 1)
    expect(store().highlighted).toContain(first.id)
  })

  // The defect this block exists for. One shared highlight set and one shared
  // timer made the flash a property of the LAST call: a second mutation inside
  // 1400ms erased the first one's windows before anyone could see them. Two
  // windows added by hand in quick succession is the human case; an agent turn
  // is three to five calls and hit it every time.
  it('leaves BOTH sets of windows flashing when two mutations land close together', () => {
    const first = addByHand({ type: 'orderbook' })
    vi.advanceTimersByTime(120)
    const second = addByHand({ type: 'trades' })

    expect(store().highlighted).toContain(first)
    expect(store().highlighted).toContain(second)
  })

  it('expires each window on its own schedule, not on the last one to arrive', () => {
    const first = addByHand({ type: 'orderbook' })
    vi.advanceTimersByTime(600)
    const second = addByHand({ type: 'trades' })

    // 1300ms after the first, 700ms after the second: neither clock has run out,
    // and the first one's is still running at all — which is the half a single
    // shared timer got wrong.
    vi.advanceTimersByTime(700)
    expect(store().highlighted).toContain(first)
    expect(store().highlighted).toContain(second)

    // 1400ms after the first. It goes on ITS clock, with the second still lit.
    vi.advanceTimersByTime(101)
    expect(store().highlighted).not.toContain(first)
    expect(store().highlighted).toContain(second)

    // And the second goes on its own clock, a full 1400ms after IT started.
    vi.advanceTimersByTime(600)
    expect(store().highlighted).toEqual([])
  })

  it('does not let a later mutation cut a flash short', () => {
    const flashed = addByHand({ type: 'orderbook' })
    vi.advanceTimersByTime(1000)

    // A seam drag passes {highlight: false}; under the old shared set it wiped
    // the highlight anyway, which is the same bug wearing a different hat.
    const [a, b] = store().workspace.windows
    store().moveWindow(a.id, a.position.x, a.position.y)
    store().moveWindow(b.id, b.position.x, b.position.y)

    expect(store().highlighted).toContain(flashed)
  })
})

describe('the flash on the path an agent turn actually arrives on', () => {
  it('flashes a window the agent created, reconstructed from the desk alone', () => {
    const [created] = agentCall({ name: 'create_window', input: { type: 'derivatives' } })
    expect(created).toBeDefined()
    expect(store().highlighted).toEqual([created])
  })

  it('flashes a window whose binding the agent changed', () => {
    const [target] = store().workspace.windows
    agentCall({
      name: 'set_window_context_binding',
      input: { windowId: target.id, symbol: 'SOL' },
    })
    expect(store().highlighted).toEqual([target.id])
  })

  // The rule is "avoid dramatic animations", and arrange_workspace
  // touches every window on the desk. Geometry is the grid's 200ms transform to
  // carry; a border that lights up on it says "six things changed" when the
  // honest answer is "everything moved one column".
  it('flashes nothing when the agent only re-tiles', () => {
    agentCall({ name: 'create_window', input: { type: 'derivatives' } })
    vi.advanceTimersByTime(1500)

    const touched = agentCall({ name: 'arrange_workspace', input: {} })
    expect(touched.length).toBeGreaterThan(1)
    expect(store().highlighted).toEqual([])
  })

  it('keeps every flash of a multi-call turn alive to the end of it', () => {
    // Three calls at 120ms apart — tighter than a real turn, which is the point.
    const [one] = agentCall({ name: 'create_window', input: { type: 'derivatives' } })
    vi.advanceTimersByTime(120)
    const [two] = agentCall({ name: 'create_window', input: { type: 'trades' } })
    vi.advanceTimersByTime(120)
    const [three] = agentCall({ name: 'create_window', input: { type: 'orderbook' } })

    expect(store().highlighted).toEqual([one, two, three])
  })

  // A different desk id is a different desk. Nothing on it is new in the sense
  // a flash reports, and the flashes still running belonged to the desk that
  // just left the screen.
  it('flashes nothing, and drops what was flashing, when a whole desk is loaded', () => {
    addByHand({ type: 'orderbook' })
    expect(store().highlighted).toHaveLength(1)

    // An explicit id because `createWorkspace` mints `ws_${now}`: two desks
    // created in the same millisecond are, to this store, one desk.
    store().replaceWorkspace(createWorkspace({ id: 'ws_elsewhere', name: 'somewhere else' }))
    expect(store().highlighted).toEqual([])
  })
})

/* --------------------------------------------------- the desk fills the view */

/** Columns × rows the windows actually cover. Equal to the whole viewport only
 *  when the desk is a tiling: no hole, no margin, nothing below the fold. */
function covered(): number {
  return store().workspace.windows.reduce((total, w) => total + w.position.w * w.position.h, 0)
}

describe('a manual change re-fills the screen', () => {
  beforeEach(() => {
    deskSeq += 1
    useWorkspaceStore
      .getState()
      .replaceWorkspace(createWorkspace({ id: `ws_fill_${deskSeq}`, name: 'fill' }))
  })

  it('tiles the desk when a window is added by hand', () => {
    store().createWindow({ type: 'chart' })
    expect(covered()).toBe(GRID_COLS * GRID_VIEWPORT_ROWS)

    store().createWindow({ type: 'orderbook' })
    expect(covered()).toBe(GRID_COLS * GRID_VIEWPORT_ROWS)

    store().createWindow({ type: 'trades' })
    expect(covered()).toBe(GRID_COLS * GRID_VIEWPORT_ROWS)
  })

  it('closes the hole a removed window leaves behind', () => {
    store().createWindow({ type: 'chart' })
    store().createWindow({ type: 'orderbook' })
    store().createWindow({ type: 'trades' })

    store().removeWindow(store().workspace.windows[1]!.id)
    expect(store().workspace.windows).toHaveLength(2)
    expect(covered()).toBe(GRID_COLS * GRID_VIEWPORT_ROWS)
  })

  it('keeps reporting what the user did, not the tiling that followed', () => {
    store().createWindow({ type: 'chart' })
    const result = store().lastResult
    expect(result?.ok).toBe(true)
    expect(result?.ok === true ? result.summary : '').toContain('Created')
    // The flash belongs to the new window alone — a whole-desk highlight after
    // every add would make "which one is new" unreadable.
    expect(store().highlighted).toEqual([store().workspace.windows[0]!.id])
  })

  it('retiles in the template last chosen', () => {
    store().createWindow({ type: 'chart' })
    store().createWindow({ type: 'orderbook' })
    store().tile('rows')

    store().createWindow({ type: 'trades' })
    // Rows: every window spans all twelve columns.
    for (const window of store().workspace.windows) {
      expect(window.position.w).toBe(GRID_COLS)
    }
  })

  // The agent lays out its own desk and narrates it. Retiling behind it would
  // overwrite a layout it just explained to the user.
  it('leaves an agent-created window where the agent put it', () => {
    store().applyAgentCall({
      name: 'create_window',
      input: { type: 'chart', position: { x: 0, y: 0, w: 6, h: 6 } },
    })
    expect(store().workspace.windows[0]!.position).toEqual({ x: 0, y: 0, w: 6, h: 6 })
    expect(covered()).toBeLessThan(GRID_COLS * GRID_VIEWPORT_ROWS)
  })
})

/* ── configure_window, from a hand ────────────────────────────────────────
   `configureWindow` was one of the four paths in KNOWN-ISSUES 10: present,
   tested, and reached by nothing. The window header's third chip is now its
   caller (WindowFrame), so these assert the two things that caller depends on —
   that a patch lands, and that a bad one comes back as a failure specific
   enough for App.tsx's refusal line to be worth reading.                   */

describe('configuring a window by hand', () => {
  function only(): ReturnType<typeof store>['workspace']['windows'][number] {
    return store().workspace.windows[0]!
  }

  it('applies a patch and leaves the rest of the config alone', () => {
    store().replaceWorkspace(createWorkspace({ id: 'ws_cfg_1', name: 'cfg' }))
    store().createWindow({ type: 'orderbook', config: { symbol: 'ETH', depth: 20 } })

    store().configureWindow(only().id, { depth: 50 })

    // depth changed; the symbol the window was pinned to did not. A patch that
    // resurrected the schema default here would silently unpin the window.
    expect(only().config).toMatchObject({ symbol: 'ETH', depth: 50 })
    expect(store().lastResult?.ok).toBe(true)
  })

  it('reports a value outside the schema instead of clamping it', () => {
    store().replaceWorkspace(createWorkspace({ id: 'ws_cfg_2', name: 'cfg' }))
    store().createWindow({ type: 'orderbook' })
    const before = store().workspace

    store().configureWindow(only().id, { depth: 500 })

    expect(store().workspace).toBe(before)
    const result = store().lastResult
    expect(result).toMatchObject({ ok: false, error: 'INVALID_CONFIG' })
    // The issue, not just the code: this is what the status bar quotes, and
    // "not valid for an orderbook window" without "depth" is half an answer.
    expect(result?.ok === false ? result.issues?.[0]?.path : undefined).toBe('depth')
  })

  it('refuses a change that would falsify the window title, and says which word', () => {
    store().replaceWorkspace(createWorkspace({ id: 'ws_cfg_3', name: 'cfg' }))
    store().createWindow({
      type: 'derivatives',
      title: 'BTC Funding',
      contextBinding: { symbol: asSymbol('BTC') },
      config: { symbol: 'BTC', mode: 'funding' },
    })

    // "BTC Funding" is true of a funding window and false of an open-interest
    // one. The header may not be allowed to go on saying it.
    store().configureWindow(only().id, { mode: 'open-interest' })

    const result = store().lastResult
    expect(result?.ok).toBe(false)
    expect(result?.ok === false ? result.message : '').toContain('funding')
    expect(only().config).toMatchObject({ mode: 'funding' })
  })
})

/* --------------------------------------------------- the focused window */

/* View state, and the whole contract is that it names a window that exists.
   Every rule below is a case where it could have gone stale, and a stale id is
   not a visible bug — it makes `P` and `close` do nothing at all, silently,
   which reads as the keyboard being broken. */
describe('the focused window is a cursor, not state', () => {
  it('never reaches the workspace', () => {
    const window = store().workspace.windows[0]
    store().focusWindow(window.id)

    expect(store().focusedWindowId).toBe(window.id)
    // Not on the desk, not on any window, and therefore not in anything
    // `serializeWorkspace` could write to a file.
    expect(JSON.stringify(store().workspace)).not.toContain('focusedWindowId')
  })

  it('refuses to point at a window that is not on the desk', () => {
    store().focusWindow('win_nowhere')
    expect(store().focusedWindowId).toBeNull()
  })

  it('clears when the focused window is closed', () => {
    const [first, second] = store().workspace.windows
    store().focusWindow(second.id)

    store().removeWindow(second.id)
    expect(store().focusedWindowId).toBeNull()

    // And survives the close of a DIFFERENT window, which is the other half.
    store().focusWindow(first.id)
    store().createWindow({ type: 'market-stats' })
    const extra = store().workspace.windows.find((w) => w.type === 'market-stats')!
    store().removeWindow(extra.id)
    expect(store().focusedWindowId).toBe(first.id)
  })

  /* An agent turn arrives as a whole new window list on the SAME desk id, and
     that is the path that would strand the cursor: a turn that closed the
     focused window leaves `P` pointing at nothing. */
  it('survives an agent turn that keeps the window, and clears one that does not', () => {
    const [first, second] = store().workspace.windows
    store().focusWindow(second.id)

    const same = store().workspace
    store().replaceWorkspace({ ...same, windows: [...same.windows] })
    expect(store().focusedWindowId).toBe(second.id)

    store().replaceWorkspace({ ...same, windows: [first] })
    expect(store().focusedWindowId).toBeNull()
  })

  it('clears unconditionally on a different desk', () => {
    const window = store().workspace.windows[0]
    store().focusWindow(window.id)

    // Load, restore, or home starting a fresh one: nothing on the previous
    // desk is still on screen, so neither is the cursor.
    store().replaceWorkspace(createWorkspace({ id: 'ws_elsewhere', name: 'elsewhere' }))
    expect(store().focusedWindowId).toBeNull()
  })
})

/* ------------------------------------------------------ one dispatch path */

/* The invariant the whole command layer was designed around, asserted rather
   than trusted. Every palette row, every hotkey and every parsed line compiles
   to a `ToolCall` and hands it to the ONE store action that turns a call into
   state. The moment a second one exists, the mouse, the model and the keyboard
   are three layout systems again. */
describe('every command goes through applyAgentCall', () => {
  /** Swap in a spy for the one dispatch action, run `body`, put it back. */
  function watchingDispatch(body: () => void): ReturnType<typeof vi.fn> {
    const through = vi.fn(() => ({ ok: true as const, summary: '', windowIds: [] }))
    const real = store().applyAgentCall
    useWorkspaceStore.setState({ applyAgentCall: through })
    try {
      body()
    } finally {
      useWorkspaceStore.setState({ applyAgentCall: real })
    }
    return through
  }

  it('routes applyCommandCall through it, as a command', () => {
    const through = watchingDispatch(() => {
      store().applyCommandCall({ name: 'create_window', input: { type: 'chart' } })
      store().applyCommandCall({ name: 'arrange_workspace', input: {} })
    })

    // Adding a window fills, the way the toolbar's `+` does …
    expect(through.mock.calls[0]?.[1]).toEqual({ origin: 'command', fill: true })
    // … and everything else does not. See `FILLED_BY_HAND`.
    expect(through.mock.calls[1]?.[1]).toEqual({ origin: 'command', fill: false })
  })

  it('carries every registry row through it, whatever the row compiles to', () => {
    const focused = store().workspace.windows[0]
    store().focusWindow(focused.id)
    const ctx = { workspace: store().workspace, focusedWindowId: focused.id }
    const offered = availableCommands(ctx)

    const through = watchingDispatch(() => {
      for (const command of offered) store().applyCommandCall(command.build(ctx)!)
    })

    expect(offered.length).toBeGreaterThan(0)
    expect(through).toHaveBeenCalledTimes(offered.length)
    for (const call of through.mock.calls) {
      expect(call[1]).toMatchObject({ origin: 'command' })
    }
  })

  /* And the other half of "no second dispatch path", which a spy cannot see:
     a second `applyToolCall` somewhere else in this file would be invisible to
     every test above and would be exactly the thing the one action layer forbids. Read the
     source and count.

     If this fails because the store was legitimately restructured, the fix is
     to make the single call site obvious again — not to raise the number. */
  it('turns a ToolCall into state in exactly one place', () => {
    // Repo-relative: vitest runs from the project root, and a path that reads
    // like the import it is guarding is easier to keep true than a URL.
    const source = readFileSync('src/renderer/stores/workspaceStore.ts', 'utf8')
    const calls = source.match(/\bapplyToolCall\(/g) ?? []
    expect(calls).toHaveLength(1)
  })
})

/* ------------------------------------------- what a command does differently */

describe('a palette command is a hand, not a turn', () => {
  it('re-tiles the desk the way the toolbar plus does', () => {
    const byHand = store().workspace
    store().createWindow({ type: 'orderbook' })
    const afterHand = store().workspace.windows.map((w) => ({ ...w.position }))

    // Same desk, same addition, through the command layer instead.
    store().replaceWorkspace(byHand)
    store().applyCommandCall({ name: 'create_window', input: { type: 'orderbook' } })

    expect(store().workspace.windows.map((w) => ({ ...w.position }))).toEqual(afterHand)
  })

  /* The fill has to be OFF for geometry or the command undoes itself: retiling
     after "make this window bigger" puts the window straight back to the size
     it was, so the command can never do anything at all. That was true of this
     store for one afternoon and only the running app showed it. */
  it('leaves a geometry command alone, the way the corner grip does', () => {
    const window = store().workspace.windows[0]
    // Narrower, which always has somewhere to go — the seeded chart is already
    // the full width of the grid.
    const narrower = window.position.w - 2

    store().applyCommandCall({
      name: 'resize_window',
      input: { windowId: window.id, w: narrower, h: window.position.h },
    })

    expect(store().workspace.windows.find((w) => w.id === window.id)?.position.w).toBe(narrower)
  })

  it('but an agent turn still arranges its own desk', () => {
    const byHand = store().workspace
    store().applyCommandCall({ name: 'create_window', input: { type: 'orderbook' } })
    const filled = store().workspace.windows.map((w) => ({ ...w.position }))

    store().replaceWorkspace(byHand)
    store().applyAgentCall({ name: 'create_window', input: { type: 'orderbook' } })

    // Not retiled: `findSlot` put it where it fits and left the rest alone.
    expect(store().workspace.windows.map((w) => ({ ...w.position }))).not.toEqual(filled)
  })

  it('answers a command that changes nothing in words a person would write', () => {
    const window = store().workspace.windows[0]
    const { w, h } = window.position

    const result = store().applyCommandCall({
      name: 'resize_window',
      input: { windowId: window.id, w, h },
    })

    expect(result.ok).toBe(false)
    expect(result.ok === false ? result.message : '').not.toContain('do not report')
    expect(result.ok === false ? result.message : '').toContain('already')
  })

  it('and records the window it adds as the user’s, not the agent’s', () => {
    store().applyCommandCall({ name: 'create_window', input: { type: 'trades' } })
    const added = store().workspace.windows.find((win) => win.type === 'trades')
    expect(added?.createdBy).toBe('user')
  })
})
