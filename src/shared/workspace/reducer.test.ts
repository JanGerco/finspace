import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setSymbolUniverse } from '../symbol-universe'
import {
  applyToolCall,
  arrangeWorkspace,
  compareSymbol,
  configureWindow,
  createDefaultWorkspace,
  createWindow,
  createWorkspace,
  forkWorkspace,
  isOverlapFree,
  MAX_WINDOWS,
  MIN_WINDOW_SIZE,
  moveWindow,
  removeWindow,
  renameWorkspace,
  findSeams,
  resizeSeam,
  resizeWindow,
  resolveWindowContext,
  setWindowContextBinding,
  setWorkspaceContext,
  insertWindowBeside,
  swapWindows,
  SYMBOL_SCOPED_WINDOW_TYPES,
  tileWorkspace,
  type LayoutTemplate,
  type ToolResult,
  type Workspace,
} from './index'
import { TOOL_NAMES, type ToolName } from './tools'
import { emptyWorkspace, snapshot, T0, T1, workspaceWith } from './test-support'
import { asSymbol } from '../primitives'

/** The first wall on a desk, named the way a `resize_seam` caller has to name
 *  it — from the window geometry, because a seam has no id. */
function seamCall(workspace: Workspace): Record<string, number | string> {
  const seam = findSeams(workspace.windows)[0]
  if (!seam) throw new Error('this desk has no seam to move')
  return {
    axis: seam.axis,
    at: seam.at,
    from: seam.from,
    to: seam.to,
    target: seam.at === seam.min ? seam.max : seam.min,
  }
}

function expectOk(result: ToolResult): asserts result is Extract<ToolResult, { ok: true }> {
  if (!result.ok) throw new Error(`expected success, got ${result.error}: ${result.message}`)
}

function expectFail(result: ToolResult): asserts result is Extract<ToolResult, { ok: false }> {
  if (result.ok) throw new Error(`expected failure, got success: ${result.summary}`)
}

/* ------------------------------------------------------------ create/remove */

describe('createWindow', () => {
  it('assigns sequential ids and a slot from the layout engine', () => {
    const workspace = workspaceWith({ type: 'chart' }, { type: 'trades' })
    expect(workspace.windows.map((w) => w.id)).toEqual(['win_1', 'win_2'])
    expect(isOverlapFree(workspace.windows)).toBe(true)
  })

  it('does not recycle the id of a removed window', () => {
    const two = workspaceWith({ type: 'chart' }, { type: 'chart' })
    const afterRemove = removeWindow(two, { windowId: 'win_1' }, { now: T1 }).workspace
    const outcome = createWindow(afterRemove, { type: 'orderbook' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows.map((w) => w.id)).toEqual(['win_2', 'win_3'])
  })

  it('applies per-type config defaults', () => {
    const workspace = workspaceWith({ type: 'orderbook' }, { type: 'derivatives' })
    expect(workspace.windows[0]!.config).toEqual({ depth: 20 })
    expect(workspace.windows[1]!.config).toEqual({ mode: 'summary' })
  })

  it('attributes the window to whoever asked', () => {
    const byUser = workspaceWith({ type: 'chart' })
    expect(byUser.windows[0]!.createdBy).toBe('user')

    const byAgent = applyToolCall(emptyWorkspace(), {
      name: 'create_window',
      input: { type: 'chart' },
    })
    expectOk(byAgent.result)
    expect(byAgent.workspace.windows[0]!.createdBy).toBe('agent')
  })

  it('rejects a config key that belongs to another window type', () => {
    const outcome = createWindow(emptyWorkspace(), { type: 'chart', config: { depth: 20 } })
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_CONFIG')
  })

  it('refuses to grow the desk past the cap', () => {
    const full = workspaceWith(
      ...Array.from({ length: MAX_WINDOWS }, () => ({ type: 'chart' as const })),
    )
    const outcome = createWindow(full, { type: 'chart' }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('WINDOW_LIMIT_REACHED')
    expect(outcome.workspace).toBe(full)
  })

  it('rejects an explicit position that leaves the grid', () => {
    const outcome = createWindow(emptyWorkspace(), {
      type: 'chart',
      position: { x: 8, y: 0, w: 8, h: 8 },
    })
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('GEOMETRY_OUT_OF_RANGE')
  })
})

describe('removeWindow', () => {
  it('removes the window and compacts what is left', () => {
    const workspace = arrangeWorkspace(
      workspaceWith({ type: 'chart' }, { type: 'orderbook' }, { type: 'market-stats' }),
      {},
      { now: T0 },
    ).workspace

    const outcome = removeWindow(workspace, { windowId: 'win_2' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows.map((w) => w.id)).toEqual(['win_1', 'win_3'])
    expect(outcome.workspace.windows[1]!.position.y).toBe(0)
    expect(isOverlapFree(outcome.workspace.windows)).toBe(true)
  })

  it('reports WINDOW_NOT_FOUND for an id that is not there', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = removeWindow(workspace, { windowId: 'win_17' }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result).toMatchObject({ error: 'WINDOW_NOT_FOUND', windowId: 'win_17' })
    expect(outcome.workspace).toBe(workspace)
  })
})

/* --------------------------------------------------------------- configure */

describe('configureWindow', () => {
  it('merges the patch, leaving untouched keys alone', () => {
    const workspace = workspaceWith({ type: 'orderbook', config: { depth: 30 } })
    const outcome = configureWindow(
      workspace,
      { windowId: 'win_1', config: { symbol: asSymbol('ETH') } },
      { now: T1 },
    )
    expectOk(outcome.result)
    expect(outcome.workspace.windows[0]!.config).toEqual({ depth: 30, symbol: 'ETH' })
  })

  it('does not resurrect a default and clobber a real value', () => {
    const workspace = workspaceWith({ type: 'orderbook', config: { depth: 30 } })
    const outcome = configureWindow(
      workspace,
      { windowId: 'win_1', config: { symbol: asSymbol('SOL') } },
      { now: T1 },
    )
    expectOk(outcome.result)
    expect(outcome.workspace.windows[0]!.config).toMatchObject({ depth: 30 })
  })

  it('setting a symbol pins the window, so the call has a visible effect', () => {
    const workspace = workspaceWith({ type: 'chart' })
    expect(workspace.windows[0]!.contextBinding.symbol).toBe('workspace')

    const outcome = configureWindow(
      workspace,
      { windowId: 'win_1', config: { symbol: asSymbol('ETH') } },
      { now: T1 },
    )
    expectOk(outcome.result)
    const next = outcome.workspace
    expect(next.windows[0]!.contextBinding.symbol).toBe('ETH')
    expect(resolveWindowContext(next.windows[0]!, next).symbol).toBe('ETH')

    const switched = setWorkspaceContext(next, { symbol: asSymbol('SOL') }, { now: T1 }).workspace
    expect(resolveWindowContext(switched.windows[0]!, switched).symbol).toBe('ETH')
  })

  it('rejects a key that does not belong to this window type', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = configureWindow(
      workspace,
      { windowId: 'win_1', config: { mode: 'funding' } },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result).toMatchObject({ error: 'INVALID_CONFIG', windowId: 'win_1' })
    expect(outcome.result.issues?.length).toBeGreaterThan(0)
    expect(outcome.workspace).toBe(workspace)
  })

  it('reports WINDOW_NOT_FOUND before looking at the config', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = configureWindow(workspace, { windowId: 'nope', config: {} }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('WINDOW_NOT_FOUND')
  })
})

/* ---------------------------------------------------------------- geometry */

describe('moveWindow', () => {
  const workspace = arrangeWorkspace(
    workspaceWith({ type: 'chart' }, { type: 'chart' }),
    {},
    { now: T0 },
  ).workspace

  it('moves the window and keeps the desk overlap-free', () => {
    const outcome = moveWindow(workspace, { windowId: 'win_2', x: 0, y: 0 }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows[1]!.position.x).toBe(0)
    expect(isOverlapFree(outcome.workspace.windows)).toBe(true)
  })

  it('the moved window wins the cell it was dropped in', () => {
    const outcome = moveWindow(workspace, { windowId: 'win_2', x: 0, y: 0 }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows[1]!.position).toMatchObject({ x: 0, y: 0 })
    expect(outcome.workspace.windows[0]!.position.y).toBeGreaterThan(0)
  })

  it('rejects a move that would push the window off the grid', () => {
    const outcome = moveWindow(workspace, { windowId: 'win_1', x: 11, y: 0 }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result).toMatchObject({
      error: 'GEOMETRY_OUT_OF_RANGE',
      windowId: 'win_1',
    })
    expect(outcome.workspace).toBe(workspace)
  })

  it('reports WINDOW_NOT_FOUND for an unknown id', () => {
    const outcome = moveWindow(workspace, { windowId: 'win_17', x: 0, y: 0 }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('WINDOW_NOT_FOUND')
  })

  // KNOWN-ISSUES 1: a call that changed nothing came back ok, and the agent
  // told the user the window had moved.
  it('refuses a move to the cell the window is already in', () => {
    const at = workspace.windows[0]!.position
    const outcome = moveWindow(workspace, { windowId: 'win_1', x: at.x, y: at.y }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result).toMatchObject({ error: 'INVALID_ARGUMENTS', windowId: 'win_1' })
    expect(outcome.result.message).toContain('already at column')
    expect(outcome.workspace).toBe(workspace)
  })

  it('refuses a move the upward compaction undoes, and says that is why', () => {
    const outcome = moveWindow(workspace, { windowId: 'win_1', x: 0, y: 6 }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result.message).toContain('settled back')
    // The row it asked for and the row it would have kept are both named, so
    // the agent can tell a rejection from a rejection it caused.
    expect(outcome.result.message).toContain('row 6')
    expect(outcome.workspace).toBe(workspace)
  })

  // Cross-track note N1 again, on the move path — and the reason the fix is
  // here rather than in the renderer. Whether this drag was a no-op is only
  // knowable AFTER the compactor runs, so no caller upstream can decline to
  // dispatch it without reimplementing compaction.
  it('says nothing when a hand drags a window the compaction puts back', () => {
    const outcome = moveWindow(
      workspace,
      { windowId: 'win_1', x: 0, y: 6 },
      { now: T1, createdBy: 'user' },
    )
    expectOk(outcome.result)
    expect(outcome.result.windowIds).toEqual([])
    expect(outcome.workspace).toBe(workspace)
  })

  it('still refuses the same no-op move for the agent, explicitly and by default', () => {
    const at = workspace.windows[0]!.position
    const args = { windowId: 'win_1', x: at.x, y: at.y }

    const asAgent = moveWindow(workspace, args, { now: T1, createdBy: 'agent' })
    expectFail(asAgent.result)
    expect(asAgent.result.message).toContain('do not report a move')

    const unattributed = moveWindow(workspace, args, { now: T1 })
    expectFail(unattributed.result)
  })

  it('still reports a real move as a success', () => {
    const outcome = moveWindow(workspace, { windowId: 'win_2', x: 0, y: 0 }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.result.summary).toContain('Moved win_2')
  })
})

describe('resizeWindow', () => {
  const workspace = workspaceWith({ type: 'chart' })

  it('applies the requested size', () => {
    const outcome = resizeWindow(workspace, { windowId: 'win_1', w: 10, h: 16 }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows[0]!.position).toMatchObject({ w: 10, h: 16 })
  })

  it('clamps up to the type minimum rather than failing the turn', () => {
    const outcome = resizeWindow(workspace, { windowId: 'win_1', w: 1, h: 1 }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows[0]!.position).toMatchObject(MIN_WINDOW_SIZE.chart)
    expect(outcome.result.summary).toContain('minimum size')
  })

  it('reports WINDOW_NOT_FOUND for an unknown id', () => {
    const outcome = resizeWindow(workspace, { windowId: 'win_17', w: 4, h: 4 }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('WINDOW_NOT_FOUND')
  })

  // The defect in KNOWN-ISSUES 1, at its root: asked to make the chart bigger,
  // the model called a tool, the reducer said ok, the chart was the same size,
  // and the agent said it had enlarged it. The reducer is the only party that
  // could see it, so the reducer says it.
  it('refuses a resize to the size the window already has', () => {
    const at = workspace.windows[0]!.position
    const outcome = resizeWindow(workspace, { windowId: 'win_1', w: at.w, h: at.h }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result).toMatchObject({ error: 'INVALID_ARGUMENTS', windowId: 'win_1' })
    expect(outcome.result.message).toContain(`already ${at.w}x${at.h}`)
    expect(outcome.workspace).toBe(workspace)
  })

  it('refuses a shrink that clamps back to the floor the window is already on', () => {
    const min = MIN_WINDOW_SIZE.chart
    const atFloor = resizeWindow(workspace, { windowId: 'win_1', w: 1, h: 1 }, { now: T1 })
    expectOk(atFloor.result)

    const again = resizeWindow(atFloor.workspace, { windowId: 'win_1', w: 1, h: 1 }, { now: T1 })
    expectFail(again.result)
    expect(again.result.message).toContain(`minimum size for a chart window (${min.w}x${min.h})`)
    expect(again.result.message).toContain('nothing changed')
    expect(again.workspace).toBe(atFloor.workspace)
  })

  it('still reports a real resize as a success, clamped or not', () => {
    const grown = resizeWindow(workspace, { windowId: 'win_1', w: 12, h: 20 }, { now: T1 })
    expectOk(grown.result)
    expect(grown.result.summary).toContain('12x20')
  })

  /* Cross-track note N1. react-grid-layout fires onResizeStop on a grab and
     release that changed no size at all, and `f2404f6` put refusals on screen,
     so a hand on a window corner was answered with copy aimed at a model:
     "do not report a resize". The refusal is right; the audience was wrong. */
  it('says nothing when a hand releases a corner at the size it grabbed', () => {
    const at = workspace.windows[0]!.position
    const outcome = resizeWindow(
      workspace,
      { windowId: 'win_1', w: at.w, h: at.h },
      { now: T1, createdBy: 'user' },
    )
    expectOk(outcome.result)
    // No ids, so the window does not flash either — nothing happened, so
    // nothing is said and nothing blinks.
    expect(outcome.result.windowIds).toEqual([])
    expect(outcome.workspace).toBe(workspace)
  })

  // The other half, and the one that matters: keeping the model honest is the
  // reason the refusal exists, and a human path must not have bought its silence.
  it('still refuses the same no-op for the agent, explicitly and by default', () => {
    const at = workspace.windows[0]!.position
    const args = { windowId: 'win_1', w: at.w, h: at.h }

    const asAgent = resizeWindow(workspace, args, { now: T1, createdBy: 'agent' })
    expectFail(asAgent.result)
    expect(asAgent.result.message).toContain('do not report a resize')

    // No options at all is a refusal too — a caller that never says who it is
    // gets the strict reading, not the quiet one.
    const unattributed = resizeWindow(workspace, args, { now: T1 })
    expectFail(unattributed.result)
  })
})

/* ------------------------------------------------------------------ origin */

/* The whole origin decision, as one table.
 *
 * A no-op is three different events depending on whose hand was on it, and the
 * middle row is the one that did not exist until the command layer needed it:
 * a TYPED command that changes nothing has to say so or the palette reads as
 * broken, but the person who typed it must never be handed copy addressed to a
 * language model.
 *
 * The bottom row is not a nicety. The refusal is the only
 * thing standing between the model and narrating a change that did not happen.
 * Nothing in the command layer may buy its silence. */
describe('who is acting decides what a no-op says', () => {
  const workspace = workspaceWith({ type: 'chart', title: 'Front Chart' })
  const at = workspace.windows[0]!.position
  const sameSize = { windowId: 'win_1', w: at.w, h: at.h }
  const samePlace = { windowId: 'win_1', x: at.x, y: at.y }

  it('says nothing to a hand on a corner', () => {
    const resized = resizeWindow(workspace, sameSize, { now: T1, createdBy: 'user' })
    expectOk(resized.result)
    expect(resized.result.windowIds).toEqual([])

    const moved = moveWindow(workspace, samePlace, { now: T1, createdBy: 'user' })
    expectOk(moved.result)
    expect(moved.result.windowIds).toEqual([])
  })

  it('answers a typed command in words a person would write', () => {
    const resized = resizeWindow(workspace, sameSize, { now: T1, createdBy: 'command' })
    expectFail(resized.result)
    // The window's own header, its own size, and a full stop. No tool names, no
    // instruction to a model, no suggestion of a call to make instead.
    expect(resized.result.message).toBe(`Front Chart is already ${at.w}×${at.h}.`)
    expect(resized.result.message).not.toContain('do not report')
    expect(resized.result.message).not.toContain('resize_seam')
    expect(resized.result.message).not.toContain('win_1')

    const moved = moveWindow(workspace, samePlace, { now: T1, createdBy: 'command' })
    expectFail(moved.result)
    expect(moved.result.message).toBe(
      `Front Chart is already at column ${at.x}, row ${at.y}.`,
    )
    expect(moved.result.message).not.toContain('do not report')
  })

  it('and still refuses the agent in the model’s words — 0.1 is not weakened', () => {
    const resized = resizeWindow(workspace, sameSize, { now: T1, createdBy: 'agent' })
    expectFail(resized.result)
    expect(resized.result.message).toContain('do not report a resize')

    const moved = moveWindow(workspace, samePlace, { now: T1, createdBy: 'agent' })
    expectFail(moved.result)
    expect(moved.result.message).toContain('do not report a move')
  })

  // The live path, through the dispatcher rather than the function: this is how
  // a palette command and an agent tool call actually arrive, and it is where
  // the origin used to be hardcoded.
  it('carries the origin through applyToolCall, and defaults to the agent', () => {
    const call = { name: 'resize_window', input: sameSize }

    const byCommand = applyToolCall(workspace, call, { createdBy: 'command' })
    expectFail(byCommand.result)
    expect(byCommand.result.message).not.toContain('do not report')

    const byAgent = applyToolCall(workspace, call, { createdBy: 'agent' })
    expectFail(byAgent.result)
    expect(byAgent.result.message).toContain('do not report a resize')

    // No options is the agent, unchanged — the agent loop passes none.
    const unsaid = applyToolCall(workspace, call)
    expectFail(unsaid.result)
    expect(unsaid.result.message).toContain('do not report a resize')
  })

  /* Attribution, which is the other half and the live one. `createdBy` on a
     window is a two-member enum in schemas.ts, so 'command' has to land as
     'user': a window a hand added through Ctrl+K is not the agent's, and
     telemetry (0.2) reads this field. */
  it('records a window built by a command as the user’s', () => {
    const byCommand = applyToolCall(
      emptyWorkspace(),
      { name: 'create_window', input: { type: 'chart' } },
      { createdBy: 'command' },
    )
    expectOk(byCommand.result)
    expect(byCommand.workspace.windows[0]!.createdBy).toBe('user')

    const byAgent = applyToolCall(emptyWorkspace(), {
      name: 'create_window',
      input: { type: 'chart' },
    })
    expectOk(byAgent.result)
    expect(byAgent.workspace.windows[0]!.createdBy).toBe('agent')
  })
})

/* ----------------------------------------------------------------- context */

describe('setWorkspaceContext', () => {
  it('changes context without touching any window', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = setWorkspaceContext(workspace, { symbol: asSymbol('SOL') }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.context.symbol).toBe('SOL')
    expect(outcome.workspace.windows).toEqual(workspace.windows)
  })

  it('keeps unmentioned context fields', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = setWorkspaceContext(workspace, { timeframe: '4h' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.context).toEqual({
      symbol: 'BTC',
      venue: 'hyperliquid',
      timeframe: '4h',
    })
  })

  it('has no seam for an account address', () => {
    // The wallet is app state, not desk state. It is not enough that the
    // schema drops one: a call that tries to set it must be REJECTED, or the
    // agent gets a tool that silently does nothing.
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = applyToolCall(workspace, {
      name: 'set_workspace_context',
      input: { accountAddress: '0xabc' },
    })
    expect(outcome.result.ok).toBe(false)
    expect(outcome.workspace).toEqual(workspace)
  })
})

describe('setWindowContextBinding', () => {
  it('pins and releases the symbol', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const pinned = setWindowContextBinding(
      workspace,
      { windowId: 'win_1', symbol: asSymbol('ETH') },
      { now: T1 },
    )
    expectOk(pinned.result)
    expect(pinned.workspace.windows[0]!.contextBinding).toEqual({ symbol: 'ETH' })

    const released = setWindowContextBinding(
      pinned.workspace,
      { windowId: 'win_1', symbol: 'workspace' },
      { now: T1 },
    )
    expectOk(released.result)
    expect(released.workspace.windows[0]!.contextBinding).toEqual({ symbol: 'workspace' })
  })

  it('changing only the timeframe leaves the symbol binding alone', () => {
    const workspace = workspaceWith({ type: 'chart', config: { symbol: 'ETH' } })
    const outcome = setWindowContextBinding(
      workspace,
      { windowId: 'win_1', timeframe: '1d' },
      { now: T1 },
    )
    expectOk(outcome.result)
    expect(outcome.workspace.windows[0]!.contextBinding).toEqual({
      symbol: 'ETH',
      timeframe: '1d',
    })
  })

  it('reports WINDOW_NOT_FOUND for an unknown id', () => {
    const outcome = setWindowContextBinding(
      workspaceWith({ type: 'chart' }),
      { windowId: 'win_17', symbol: asSymbol('ETH') },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('WINDOW_NOT_FOUND')
  })
})

describe('compareSymbol', () => {
  /** The desk turn 1 leaves: everything following, workspace on BTC. */
  function btcDesk(): Workspace {
    return workspaceWith(
      { type: 'chart' },
      { type: 'market-stats' },
      { type: 'positions' },
      { type: 'derivatives' },
    )
  }

  it('pins the incumbent side AND the newcomer, which is the whole point', () => {
    const outcome = compareSymbol(btcDesk(), { symbol: asSymbol('ETH'), types: ['chart'] }, { now: T1 })
    expectOk(outcome.result)

    const bindings = Object.fromEntries(
      outcome.workspace.windows.map((w) => [w.id, w.contextBinding.symbol]),
    )
    // win_1 chart, win_2 market-stats, win_4 derivatives were following BTC.
    expect(bindings['win_1']).toBe('BTC')
    expect(bindings['win_2']).toBe('BTC')
    expect(bindings['win_4']).toBe('BTC')
    // ...and the ETH window it added is pinned to ETH, not left following.
    expect(bindings['win_5']).toBe('ETH')
  })

  it('leaves the workspace symbol alone — the incumbent is held by its pins now', () => {
    const outcome = compareSymbol(btcDesk(), { symbol: asSymbol('ETH'), types: ['chart'] }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.context.symbol).toBe('BTC')
  })

  it('leaves positions following: an account book is not one market', () => {
    const outcome = compareSymbol(btcDesk(), { symbol: asSymbol('ETH'), types: ['chart'] }, { now: T1 })
    expectOk(outcome.result)
    const positions = outcome.workspace.windows.find((w) => w.type === 'positions')
    expect(positions?.contextBinding.symbol).toBe('workspace')
  })

  it('does not disturb a window already pinned to a third symbol', () => {
    let workspace = btcDesk()
    workspace = setWindowContextBinding(workspace, { windowId: 'win_2', symbol: asSymbol('SOL') }).workspace
    const outcome = compareSymbol(workspace, { symbol: asSymbol('ETH'), types: ['chart'] }, { now: T1 })
    expectOk(outcome.result)
    const win2 = outcome.workspace.windows.find((w) => w.id === 'win_2')
    expect(win2?.contextBinding.symbol).toBe('SOL')
  })

  it('defaults to a single chart, which is what a bare "compare X" asks for', () => {
    const outcome = applyToolCall(btcDesk(), { name: 'compare_symbol', input: { symbol: 'ETH' } })
    expectOk(outcome.result)
    const added = outcome.workspace.windows.filter((w) => w.contextBinding.symbol === 'ETH')
    expect(added.map((w) => w.type)).toEqual(['chart'])
  })

  it('puts the requested timeframe on the comparison chart only', () => {
    const outcome = compareSymbol(
      btcDesk(),
      { symbol: asSymbol('ETH'), types: ['chart', 'market-stats'], timeframe: '1h' },
      { now: T1 },
    )
    expectOk(outcome.result)
    const chart = outcome.workspace.windows.find((w) => w.id === 'win_5')
    expect(chart?.type).toBe('chart')
    expect(chart?.type === 'chart' ? chart.config.timeframe : undefined).toBe('1h')
  })

  it('reports both halves, so the model does not have to re-read the desk', () => {
    const outcome = compareSymbol(
      btcDesk(),
      { symbol: asSymbol('ETH'), types: ['chart', 'derivatives'] },
      { now: T1 },
    )
    expectOk(outcome.result)
    expect(outcome.result.summary).toContain('Pinned 3 window(s) to BTC')
    expect(outcome.result.summary).toContain('added 2 ETH window(s)')
    expect(outcome.result.windowIds).toEqual(['win_1', 'win_2', 'win_4', 'win_5', 'win_6'])
  })

  it('refuses to compare the desk against itself, changing nothing', () => {
    const workspace = btcDesk()
    const before = snapshot(workspace)
    const outcome = compareSymbol(workspace, { symbol: asSymbol('BTC'), types: ['chart'] }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
    expect(outcome.workspace).toEqual(before)
  })

  it('refuses a duplicated window type, changing nothing', () => {
    const workspace = btcDesk()
    const before = snapshot(workspace)
    const outcome = compareSymbol(
      workspace,
      { symbol: asSymbol('ETH'), types: ['chart', 'chart'] },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
    expect(outcome.workspace).toEqual(before)
  })

  // The atomicity that matters: a comparison that half-ran would leave exactly
  // the lopsided desk this tool exists to prevent — incumbent pinned, newcomer
  // missing, or worse, some of each.
  it('creates NOTHING and pins nothing when the set would not fit', () => {
    let workspace = emptyWorkspace()
    for (let i = 0; i < MAX_WINDOWS - 2; i += 1) {
      workspace = createWindow(workspace, { type: 'chart' }).workspace
    }
    expect(workspace.windows.length).toBe(MAX_WINDOWS - 2)
    const before = snapshot(workspace)

    const outcome = compareSymbol(
      workspace,
      { symbol: asSymbol('ETH'), types: ['chart', 'market-stats', 'derivatives'] },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('WINDOW_LIMIT_REACHED')
    expect(outcome.workspace).toEqual(before)
  })

  it('accepts a set that fits exactly', () => {
    let workspace = emptyWorkspace()
    for (let i = 0; i < MAX_WINDOWS - 2; i += 1) {
      workspace = createWindow(workspace, { type: 'chart' }).workspace
    }
    const outcome = compareSymbol(
      workspace,
      { symbol: asSymbol('ETH'), types: ['chart', 'market-stats'] },
      { now: T1 },
    )
    expectOk(outcome.result)
    expect(outcome.workspace.windows.length).toBe(MAX_WINDOWS)
  })

  it('is a no-op on the pinning half when nothing was following', () => {
    let workspace = workspaceWith({ type: 'chart' }, { type: 'market-stats' })
    workspace = setWindowContextBinding(workspace, { windowId: 'win_1', symbol: asSymbol('BTC') }).workspace
    workspace = setWindowContextBinding(workspace, { windowId: 'win_2', symbol: asSymbol('BTC') }).workspace
    const outcome = compareSymbol(workspace, { symbol: asSymbol('ETH'), types: ['chart'] }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.result.summary).toContain('Pinned 0 window(s)')
    // The postcondition still holds, which is what the caller relies on.
    expect(
      outcome.workspace.windows.every((w) => w.contextBinding.symbol !== 'workspace'),
    ).toBe(true)
  })

  it('offers no window type that could not be pinned to the new symbol', () => {
    // A `positions` comparison window would come back bound to the workspace —
    // an unpinned newcomer, the exact shape this tool rules out.
    const outcome = applyToolCall(btcDesk(), {
      name: 'compare_symbol',
      input: { symbol: 'ETH', types: ['positions'] },
    })
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
  })

  it('every offered type really does end up pinned', () => {
    const outcome = compareSymbol(
      workspaceWith({ type: 'chart' }),
      { symbol: asSymbol('ETH'), types: [...SYMBOL_SCOPED_WINDOW_TYPES] },
      { now: T1 },
    )
    expectOk(outcome.result)
    const added = outcome.workspace.windows.filter((w) => w.id !== 'win_1')
    expect(added.length).toBe(SYMBOL_SCOPED_WINDOW_TYPES.length)
    expect(added.every((w) => w.contextBinding.symbol === 'ETH')).toBe(true)
  })
})

describe('renameWorkspace', () => {
  it('renames without touching anything else', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = renameWorkspace(workspace, { name: 'Squeeze Watch' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.name).toBe('Squeeze Watch')
    expect(outcome.workspace.windows).toEqual(workspace.windows)
  })
})

describe('arrangeWorkspace', () => {
  it('rebuilds the layout around the hinted primary', () => {
    const workspace = workspaceWith({ type: 'chart' }, { type: 'trades' }, { type: 'market-stats' })
    const outcome = arrangeWorkspace(workspace, { primaryWindowId: 'win_3' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows[2]!.position).toEqual({ x: 0, y: 0, w: 8, h: 20 })
    expect(isOverlapFree(outcome.workspace.windows)).toBe(true)
  })

  it('rejects a primary id that does not exist', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = arrangeWorkspace(workspace, { primaryWindowId: 'win_17' }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result).toMatchObject({ error: 'WINDOW_NOT_FOUND', windowId: 'win_17' })
    expect(outcome.workspace).toBe(workspace)
  })
})

describe('swapWindows', () => {
  function pair(): Workspace {
    return workspaceWith(
      { type: 'chart', position: { x: 0, y: 0, w: 8, h: 20 } },
      { type: 'trades', position: { x: 8, y: 0, w: 4, h: 10 } },
      { type: 'market-stats', position: { x: 8, y: 10, w: 4, h: 10 } },
    )
  }

  it('gives each window the other slot, and touches nothing else', () => {
    const workspace = pair()
    const [chart, trades, stats] = workspace.windows
    const outcome = swapWindows(
      workspace,
      { windowId: chart!.id, withWindowId: trades!.id },
      { now: T1 },
    )
    expectOk(outcome.result)

    expect(outcome.workspace.windows[0]!.position).toEqual(trades!.position)
    expect(outcome.workspace.windows[1]!.position).toEqual(chart!.position)
    expect(outcome.workspace.windows[2]!.position).toEqual(stats!.position)
    // Order out is order in: the array is user-visible ordering, not geometry.
    expect(outcome.workspace.windows.map((w) => w.id)).toEqual(workspace.windows.map((w) => w.id))
    expect(isOverlapFree(outcome.workspace.windows)).toBe(true)
    expect(outcome.result.windowIds).toEqual([chart!.id, trades!.id])
  })

  // A swap hands over the RECTANGLE, so the pair has to fit each other's slots.
  it('refuses a slot the window could not render in', () => {
    const workspace = workspaceWith(
      { type: 'chart', position: { x: 0, y: 0, w: 9, h: 20 } },
      { type: 'orderbook', position: { x: 9, y: 0, w: 3, h: 20 } },
    )
    const outcome = swapWindows(
      workspace,
      { windowId: workspace.windows[0]!.id, withWindowId: workspace.windows[1]!.id },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('GEOMETRY_OUT_OF_RANGE')
    expect(outcome.result.message).toContain('at least 4x6')
    expect(outcome.workspace).toBe(workspace)
  })

  it('refuses a window that is not there', () => {
    const workspace = pair()
    const outcome = swapWindows(
      workspace,
      { windowId: workspace.windows[0]!.id, withWindowId: 'win_17' },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result).toMatchObject({ error: 'WINDOW_NOT_FOUND', windowId: 'win_17' })
    expect(outcome.workspace).toBe(workspace)
  })

  it('refuses to swap a window with itself', () => {
    const workspace = pair()
    const id = workspace.windows[0]!.id
    const outcome = swapWindows(workspace, { windowId: id, withWindowId: id }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
    expect(outcome.workspace).toBe(workspace)
  })
})

describe('insertWindowBeside', () => {
  function desk(): Workspace {
    return workspaceWith(
      { type: 'chart', position: { x: 0, y: 0, w: 8, h: 20 } },
      { type: 'trades', position: { x: 8, y: 0, w: 4, h: 10 } },
      { type: 'market-stats', position: { x: 8, y: 10, w: 4, h: 10 } },
    )
  }

  it('takes half the slot it was dropped on, and half of nothing else', () => {
    const workspace = desk()
    const [chart, , stats] = workspace.windows
    const outcome = insertWindowBeside(
      workspace,
      { windowId: stats!.id, besideWindowId: chart!.id, side: 'left' },
      { now: T1 },
    )
    expectOk(outcome.result)

    const after = outcome.workspace.windows
    expect(after[2]!.position).toEqual({ x: 0, y: 0, w: 4, h: 20 })
    expect(after[0]!.position).toEqual({ x: 4, y: 0, w: 4, h: 20 })
    // The third window is where it always was: the room came out of one slot.
    expect(after[1]!.position).toEqual({ x: 8, y: 0, w: 4, h: 10 })
    expect(isOverlapFree(after)).toBe(true)
    expect(outcome.result.windowIds).toEqual([stats!.id, chart!.id])
  })

  it('lands against the wall it was dropped on', () => {
    const workspace = desk()
    const [chart, , stats] = workspace.windows
    const outcome = insertWindowBeside(
      workspace,
      { windowId: stats!.id, besideWindowId: chart!.id, side: 'bottom' },
      { now: T1 },
    )
    expectOk(outcome.result)
    expect(outcome.workspace.windows[2]!.position).toEqual({ x: 0, y: 10, w: 8, h: 10 })
    expect(outcome.workspace.windows[0]!.position).toEqual({ x: 0, y: 0, w: 8, h: 10 })
  })

  // Same rule a swap is refused under: the gesture is only offered where it can
  // actually happen, and the reducer is where that is decided.
  it('refuses a half too small to render what would stand in it', () => {
    const workspace = workspaceWith(
      { type: 'chart', position: { x: 0, y: 0, w: 8, h: 20 } },
      { type: 'orderbook', position: { x: 8, y: 0, w: 4, h: 20 } },
    )
    const outcome = insertWindowBeside(
      workspace,
      {
        windowId: workspace.windows[0]!.id,
        besideWindowId: workspace.windows[1]!.id,
        side: 'left',
      },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('GEOMETRY_OUT_OF_RANGE')
    expect(outcome.result.message).toContain('at least 4x6')
    expect(outcome.workspace).toBe(workspace)
  })

  it('refuses a slot with no room to split', () => {
    const workspace = workspaceWith(
      { type: 'market-stats', position: { x: 0, y: 0, w: 11, h: 8 } },
      { type: 'market-stats', position: { x: 11, y: 0, w: 1, h: 8 } },
    )
    const outcome = insertWindowBeside(
      workspace,
      {
        windowId: workspace.windows[0]!.id,
        besideWindowId: workspace.windows[1]!.id,
        side: 'right',
      },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('GEOMETRY_OUT_OF_RANGE')
    expect(outcome.workspace).toBe(workspace)
  })

  it('refuses a window that is not there, and a window beside itself', () => {
    const workspace = desk()
    const id = workspace.windows[0]!.id

    const missing = insertWindowBeside(
      workspace,
      { windowId: id, besideWindowId: 'win_17', side: 'top' },
      { now: T1 },
    )
    expectFail(missing.result)
    expect(missing.result).toMatchObject({ error: 'WINDOW_NOT_FOUND', windowId: 'win_17' })

    const itself = insertWindowBeside(
      workspace,
      { windowId: id, besideWindowId: id, side: 'top' },
      { now: T1 },
    )
    expectFail(itself.result)
    expect(itself.result.error).toBe('INVALID_ARGUMENTS')
    expect(itself.workspace).toBe(workspace)
  })
})

describe('resizeSeam', () => {
  /** A chart with a column of two beside it — the desk in the bug report. */
  function deskWithColumn(): Workspace {
    const workspace = workspaceWith(
      { type: 'chart', position: { x: 0, y: 0, w: 8, h: 20 } },
      { type: 'trades', position: { x: 8, y: 0, w: 4, h: 10 } },
      { type: 'market-stats', position: { x: 8, y: 10, w: 4, h: 10 } },
    )
    return workspace
  }

  it('moves both sides of the wall in one action', () => {
    const workspace = deskWithColumn()
    const outcome = resizeSeam(
      workspace,
      { axis: 'x', at: 8, from: 0, to: 20, target: 6 },
      { now: T1 },
    )
    expectOk(outcome.result)

    expect(outcome.workspace.windows.map((w) => w.position)).toEqual([
      { x: 0, y: 0, w: 6, h: 20 },
      { x: 6, y: 0, w: 6, h: 10 },
      { x: 6, y: 10, w: 6, h: 10 },
    ])
    // Still a tiling: what one side lost the other gained, exactly.
    expect(isOverlapFree(outcome.workspace.windows)).toBe(true)
    expect(outcome.result.windowIds).toHaveLength(3)
  })

  it('names the windows it moved so a caller can follow the desk', () => {
    const workspace = deskWithColumn()
    const seam = findSeams(workspace.windows).find((s) => s.axis === 'y')!
    const outcome = resizeSeam(
      workspace,
      { axis: 'y', at: seam.at, from: seam.from, to: seam.to, target: 14 },
      { now: T1 },
    )
    expectOk(outcome.result)
    expect(outcome.workspace.windows[1]!.position.h).toBe(14)
    expect(outcome.workspace.windows[2]!.position).toEqual({ x: 8, y: 14, w: 4, h: 6 })
    expect(outcome.result.windowIds).toEqual([
      workspace.windows[1]!.id,
      workspace.windows[2]!.id,
    ])
  })

  it('refuses a wall that is not there, and changes nothing', () => {
    const workspace = deskWithColumn()
    const outcome = resizeSeam(
      workspace,
      { axis: 'x', at: 5, from: 0, to: 20, target: 4 },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
    expect(outcome.workspace).toBe(workspace)
  })

  it('clamps to the minimum instead of failing the drag', () => {
    const workspace = deskWithColumn()
    const outcome = resizeSeam(
      workspace,
      { axis: 'x', at: 8, from: 0, to: 20, target: -3 },
      { now: T1 },
    )
    expectOk(outcome.result)
    expect(outcome.workspace.windows[0]!.position.w).toBe(MIN_WINDOW_SIZE.chart.w)
    expect(outcome.result.summary).toContain('to 4')
  })
})

describe('tileWorkspace', () => {
  it('lays the desk out to fill the screen', () => {
    const workspace = workspaceWith({ type: 'chart' }, { type: 'orderbook' }, { type: 'trades' })
    const outcome = tileWorkspace(workspace, { template: 'grid' }, { now: T1 })
    expectOk(outcome.result)

    const covered = outcome.workspace.windows.reduce(
      (total, w) => total + w.position.w * w.position.h,
      0,
    )
    expect(covered).toBe(12 * 20)
    expect(isOverlapFree(outcome.workspace.windows)).toBe(true)
    expect(outcome.workspace.updatedAt).toBe(T1)
  })

  it('names every window it moved, so the desk can flash them', () => {
    const workspace = workspaceWith({ type: 'chart' }, { type: 'orderbook' })
    const outcome = tileWorkspace(workspace, { template: 'columns' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.result.windowIds).toEqual(workspace.windows.map((w) => w.id))
  })

  // A desk that cannot fit is a real state, not an error — but it must be said
  // out loud rather than left for the user to discover by scrolling.
  it('says so when the minimums do not fit one screen', () => {
    const workspace = workspaceWith(
      ...Array.from({ length: 12 }, () => ({ type: 'chart' as const })),
    )
    const outcome = tileWorkspace(workspace, { template: 'grid' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.result.summary).toContain('scrolls')
  })

  it('refuses a template it does not have and changes nothing', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = tileWorkspace(
      workspace,
      { template: 'diagonal' as unknown as LayoutTemplate },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
    expect(outcome.workspace).toBe(workspace)
  })

  it('is a no-op on an empty desk rather than a failure', () => {
    const workspace = emptyWorkspace()
    const outcome = tileWorkspace(workspace, { template: 'auto' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows).toEqual([])
  })
})

/* -------------------------------------------------------------- purity */

describe('purity', () => {
  const actions: ((workspace: Workspace) => unknown)[] = [
    (w) => createWindow(w, { type: 'orderbook' }, { now: T1 }),
    (w) => removeWindow(w, { windowId: 'win_1' }, { now: T1 }),
    (w) => configureWindow(w, { windowId: 'win_1', config: { symbol: asSymbol('ETH') } }, { now: T1 }),
    (w) => moveWindow(w, { windowId: 'win_1', x: 2, y: 2 }, { now: T1 }),
    (w) => resizeWindow(w, { windowId: 'win_1', w: 6, h: 8 }, { now: T1 }),
    (w) => setWorkspaceContext(w, { symbol: asSymbol('SOL') }, { now: T1 }),
    (w) => setWindowContextBinding(w, { windowId: 'win_1', symbol: asSymbol('ETH') }, { now: T1 }),
    (w) => compareSymbol(w, { symbol: asSymbol('ETH'), types: ['chart'] }, { now: T1 }),
    (w) => renameWorkspace(w, { name: 'Renamed' }, { now: T1 }),
    (w) => arrangeWorkspace(w, { primaryWindowId: 'win_2' }, { now: T1 }),
  ]

  it.each(actions.map((fn, i) => [i, fn] as const))('action %i does not mutate its input', (_i, fn) => {
    const workspace = workspaceWith({ type: 'chart' }, { type: 'market-stats' })
    const before = snapshot(workspace)
    fn(workspace)
    expect(workspace).toEqual(before)
  })

  it('stamps updatedAt from the injected clock, leaving createdAt alone', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = renameWorkspace(workspace, { name: 'X' }, { now: T1 })
    expect(outcome.workspace.updatedAt).toBe(T1)
    expect(outcome.workspace.createdAt).toBe(T0)
  })
})

/* -------------------------------------------------------- applyToolCall */

describe('applyToolCall', () => {
  const workspace = workspaceWith({ type: 'chart' }, { type: 'trades' })
  const seamDesk = workspaceWith(
    { type: 'chart', position: { x: 0, y: 0, w: 8, h: 20 } },
    { type: 'trades', position: { x: 8, y: 0, w: 4, h: 20 } },
  )

  // Keyed by tool name and checked against TOOL_NAMES below, so a tool added to
  // the action space without a dispatch case fails here rather than in a live
  // run — which is exactly how tile_workspace and resize_seam stayed
  // unreachable while the suite was green (KNOWN-ISSUES 7).
  const DISPATCH: Record<ToolName, unknown> = {
    get_workspace_state: {},
    // The other READ. No query, which is the "what are the busiest markets"
    // call, and the one that has to answer even when the universe never loaded.
    list_symbols: {},
    create_window: { type: 'orderbook' },
    configure_window: { windowId: 'win_1', config: { timeframe: '1h' } },
    // Not 0,0 — win_1 is already there, and a move that changes nothing is a
    // refusal now.
    move_window: { windowId: 'win_1', x: 4, y: 0 },
    resize_window: { windowId: 'win_1', w: 6, h: 8 },
    set_workspace_context: { symbol: 'ETH' },
    set_window_context_binding: { windowId: 'win_1', symbol: 'workspace' },
    rename_workspace: { name: 'Desk' },
    arrange_workspace: { primaryWindowId: 'win_1' },
    // Absent from this list until the coverage check below was written, which
    // is the point of the coverage check.
    compare_symbol: { symbol: 'ETH' },
    tile_workspace: { template: 'grid' },
    resize_seam: seamCall(seamDesk),
    remove_window: { windowId: 'win_1' },
  }

  /** Two windows side by side make no wall; `resize_seam` needs one that does. */
  const ON: Partial<Record<ToolName, Workspace>> = { resize_seam: seamDesk }

  it('dispatches every tool name', () => {
    for (const name of TOOL_NAMES) {
      const outcome = applyToolCall(ON[name] ?? workspace, { name, input: DISPATCH[name] }, {
        now: T1,
      })
      expectOk(outcome.result)
    }
  })

  it('covers every tool in TOOL_NAMES — no tool is left undispatched', () => {
    expect(Object.keys(DISPATCH).sort()).toEqual([...TOOL_NAMES].sort())
  })

  it('returns the trimmed state for get_workspace_state', () => {
    const outcome = applyToolCall(workspace, { name: 'get_workspace_state' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.result.state?.windows.map((w) => w.id)).toEqual(['win_1', 'win_2'])
    expect(outcome.workspace).toBe(workspace)
  })

  it('rejects an unknown tool', () => {
    const outcome = applyToolCall(workspace, { name: 'delete_everything' }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result).toMatchObject({ error: 'UNKNOWN_TOOL', tool: 'delete_everything' })
    expect(outcome.workspace).toBe(workspace)
  })

  it('rejects an invented window type', () => {
    const outcome = applyToolCall(
      workspace,
      { name: 'create_window', input: { type: 'candlestick-heatmap' } },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result).toMatchObject({ error: 'INVALID_ARGUMENTS', tool: 'create_window' })
  })

  /* ── The listing gate ────────────────────────────────────────────────────
     `symbolSchema` checks SHAPE only, because it also parses saved desks
     (`docs/design/symbol-universe.md`, sections 1 and 4). Membership is checked HERE, on
     every argument that puts a symbol onto the desk, and these are the cases
     that pin it. The suite drives the universe rather than a fetch, which is
     what lets the reducer consult it and stay deterministic.               */

  describe('the listing gate', () => {
    afterEach(() => setSymbolUniverse(null))

    it('refuses a well-formed ticker the venue does not list', () => {
      setSymbolUniverse(['BTC', 'ETH', 'SOL'])
      const outcome = applyToolCall(
        workspace,
        { name: 'set_workspace_context', input: { symbol: 'DOGE' } },
        { now: T1 },
      )
      expectFail(outcome.result)
      expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
      expect(outcome.workspace).toBe(workspace)
    })

    it('names the venue and points at the tool that answers the question', () => {
      setSymbolUniverse(['BTC'])
      const outcome = applyToolCall(
        workspace,
        { name: 'set_workspace_context', input: { symbol: 'DOGE' } },
        { now: T1 },
      )
      expectFail(outcome.result)
      expect(outcome.result.message).toContain('hyperliquid')
      expect(outcome.result.message).toContain('DOGE')
      expect(outcome.result.message).toContain('list_symbols')
    })

    it('gates a window config and a binding too, not only the desk', () => {
      setSymbolUniverse(['BTC', 'ETH'])

      const created = applyToolCall(
        workspace,
        { name: 'create_window', input: { type: 'chart', config: { symbol: 'DOGE' } } },
        { now: T1 },
      )
      expectFail(created.result)

      const bound = applyToolCall(
        workspace,
        { name: 'set_window_context_binding', input: { windowId: 'win_1', symbol: 'DOGE' } },
        { now: T1 },
      )
      expectFail(bound.result)

      const compared = applyToolCall(
        workspace,
        { name: 'compare_symbol', input: { symbol: 'DOGE' } },
        { now: T1 },
      )
      expectFail(compared.result)
    })

    it('resolves to the VENUE spelling, so kpepe reaches kPEPE', () => {
      // Case-insensitive on the way in, exact on the way through. Upper-casing
      // `kPEPE` would name a market Hyperliquid does not have, so resolution is
      // a lookup and never a transformation.
      setSymbolUniverse(['BTC', 'kPEPE'])
      const outcome = applyToolCall(
        workspace,
        { name: 'set_workspace_context', input: { symbol: 'KPEPE' } },
        { now: T1 },
      )
      expectOk(outcome.result)
      expect(outcome.workspace.context.symbol).toBe('kPEPE')
      // Never silently: the summary quotes what it resolved to.
      expect(outcome.result.summary).toContain('kPEPE')
    })

    it('is OPEN while the universe has not loaded', () => {
      // The cold-start answer, and it is deliberate. Refusing every symbol
      // because we could not reach the venue would make an offline app reject
      // its own saved desks — a worse failure than a window that cannot fill.
      setSymbolUniverse(null)
      const outcome = applyToolCall(
        workspace,
        { name: 'set_workspace_context', input: { symbol: 'DOGE' } },
        { now: T1 },
      )
      expectOk(outcome.result)
      expect(outcome.workspace.context.symbol).toBe('DOGE')
    })

    it('still refuses a string no feed key could carry, loaded or not', () => {
      // Shape is the schema's half of the job and it does not depend on a fetch.
      for (const universe of [null, ['BTC']]) {
        setSymbolUniverse(universe)
        const outcome = applyToolCall(
          workspace,
          { name: 'set_workspace_context', input: { symbol: 'PURR/USDC' } },
          { now: T1 },
        )
        expectFail(outcome.result)
        expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
      }
    })
  })

  it('rejects an unsupported timeframe', () => {
    const outcome = applyToolCall(
      workspace,
      { name: 'create_window', input: { type: 'chart', config: { timeframe: '3s' } } },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
  })

  it('rejects a malformed config', () => {
    const outcome = applyToolCall(
      workspace,
      { name: 'create_window', input: { type: 'orderbook', config: { depth: 'deep' } } },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
    expect(outcome.result.issues?.length).toBeGreaterThan(0)
  })

  it('rejects out-of-range geometry at the schema before the reducer sees it', () => {
    const outcome = applyToolCall(
      workspace,
      { name: 'move_window', input: { windowId: 'win_1', x: 99, y: 0 } },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
  })

  it('rejects an empty context change rather than pretending to act', () => {
    const outcome = applyToolCall(
      workspace,
      { name: 'set_workspace_context', input: {} },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
  })

  it('rejects unknown argument keys', () => {
    const outcome = applyToolCall(
      workspace,
      { name: 'rename_workspace', input: { name: 'X', colour: 'red' } },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
  })

  it('treats a missing input as an empty object', () => {
    const outcome = applyToolCall(workspace, { name: 'create_window' }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
  })

  it('never corrupts state on failure', () => {
    const before = snapshot(workspace)
    for (const call of [
      { name: 'nope' },
      { name: 'remove_window', input: { windowId: 'ghost' } },
      { name: 'create_window', input: { type: 'nope' } },
      { name: 'configure_window', input: { windowId: 'win_1', config: { depth: 5 } } },
    ]) {
      const outcome = applyToolCall(workspace, call, { now: T1 })
      expectFail(outcome.result)
      expect(outcome.workspace).toEqual(before)
    }
  })
})

/* ----------------------------------------------------------- factories */

describe('workspace factories', () => {
  it('creates an empty, schema-valid workspace with defaulted context', () => {
    const workspace = createWorkspace({ id: 'ws_x', name: 'Desk', now: T0 })
    expect(workspace).toEqual({
      id: 'ws_x',
      name: 'Desk',
      context: { symbol: 'BTC', venue: 'hyperliquid', timeframe: '15m' },
      windows: [],
      createdAt: T0,
      updatedAt: T0,
    })
  })

  it('builds the starting desk: chart primary, agent beside it, stats below', () => {
    const workspace = createDefaultWorkspace({ id: 'ws_x', now: T0 })
    expect(workspace.windows.map((w) => w.type)).toEqual(['chart', 'trades', 'market-stats'])
    expect(workspace.windows[0]!.position).toEqual({ x: 0, y: 0, w: 8, h: 20 })
    expect(workspace.windows[1]!.position).toEqual({ x: 8, y: 0, w: 4, h: 10 })
    expect(isOverlapFree(workspace.windows)).toBe(true)
    expect(workspace.windows.every((w) => w.createdBy === 'user')).toBe(true)
  })

  it('starts on the workspace symbol, so one context change moves the whole desk', () => {
    const workspace = createDefaultWorkspace({ id: 'ws_x', now: T0, symbol: asSymbol('SOL') })
    expect(workspace.context.symbol).toBe('SOL')
    for (const window of workspace.windows) {
      expect(resolveWindowContext(window, workspace).symbol).toBe('SOL')
    }
  })

  it('forks a desk under a new identity, keeping every window and the context', () => {
    const original = createDefaultWorkspace({ id: 'ws_x', now: T0, symbol: asSymbol('SOL') })
    const forked = forkWorkspace(original, { id: 'ws_y', name: 'Squeeze Watch', now: T1 })

    expect(forked.id).toBe('ws_y')
    expect(forked.name).toBe('Squeeze Watch')
    expect(forked.createdAt).toBe(T1)
    expect(forked.updatedAt).toBe(T1)
    expect(forked.context).toEqual(original.context)
    expect(forked.windows).toEqual(original.windows)
    // The original is a value, not a thing to be edited in place.
    expect(original.id).toBe('ws_x')
  })

  it('keeps the name when the fork is not given one', () => {
    const forked = forkWorkspace(createWorkspace({ id: 'ws_x', name: 'Desk', now: T0 }), {
      now: T1,
    })
    expect(forked.name).toBe('Desk')
    expect(forked.id).not.toBe('ws_x')
  })

  it('mints a fresh id per fork even inside one millisecond, so a save cannot overwrite the last', () => {
    const first = forkWorkspace(createWorkspace({ id: 'ws_x', now: T0 }), { now: T1 })
    const second = forkWorkspace(first, { now: T1 })
    const third = forkWorkspace(second, { now: T1 })

    expect(new Set([first.id, second.id, third.id]).size).toBe(3)
  })
})

/* --------------------------------------------------------- demo scenarios */

describe('demo scenarios', () => {
  it('Scenario C: remove the order book, then recompute the layout', () => {
    let workspace = workspaceWith(
      { type: 'chart' },
      { type: 'orderbook' },
      { type: 'positions' },
      { type: 'derivatives' },
    )
    workspace = applyToolCall(workspace, {
      name: 'remove_window',
      input: { windowId: 'win_2' },
    }).workspace
    const outcome = applyToolCall(workspace, {
      name: 'arrange_workspace',
      input: { primaryWindowId: 'win_1', importance: ['win_3', 'win_4'] },
    })
    expectOk(outcome.result)
    expect(outcome.workspace.windows.map((w) => w.id)).toEqual(['win_1', 'win_3', 'win_4'])
    expect(outcome.workspace.windows[0]!.position).toEqual({ x: 0, y: 0, w: 8, h: 20 })
    expect(isOverlapFree(outcome.workspace.windows)).toBe(true)
  })

  it('Scenario B: compare ETH, then Scenario D has exactly one reading', () => {
    // Turn 1 leaves a BTC desk, everything following.
    let workspace = workspaceWith(
      { type: 'chart' },
      { type: 'market-stats' },
      { type: 'positions' },
    )

    // Turn 2: "Compare ETH." — one call, both sides bound.
    workspace = applyToolCall(workspace, {
      name: 'compare_symbol',
      input: { symbol: 'ETH', types: ['chart'] },
    }).workspace
    expect(workspace.windows.map((w) => resolveWindowContext(w, workspace).symbol)).toEqual([
      'BTC',
      'BTC',
      'BTC',
      'ETH',
    ])

    // Turn 3: "Keep BTC fixed and switch the rest to SOL." Release the ETH
    // window, move the workspace once. The BTC side cannot drift, because it is
    // pinned rather than merely sitting on the workspace symbol.
    workspace = applyToolCall(workspace, {
      name: 'set_window_context_binding',
      input: { windowId: 'win_4', symbol: 'workspace' },
    }).workspace
    workspace = applyToolCall(workspace, {
      name: 'set_workspace_context',
      input: { symbol: 'SOL' },
    }).workspace

    expect(workspace.windows.map((w) => resolveWindowContext(w, workspace).symbol)).toEqual([
      'BTC',
      'BTC',
      'SOL',
      'SOL',
    ])
    // The inverted desk that made this a coin flip: BTC following, ETH pinned.
    // With compare_symbol it is unreachable — the BTC side is pinned to BTC.
    expect(
      workspace.windows.filter((w) => w.contextBinding.symbol === 'BTC').length,
    ).toBe(2)
  })

  it('Scenario D: switch everything to SOL except the BTC chart', () => {
    let workspace = workspaceWith(
      { type: 'chart' },
      { type: 'derivatives', config: { mode: 'funding' } },
      { type: 'market-stats' },
    )
    // "Keep that BTC chart fixed."
    workspace = applyToolCall(workspace, {
      name: 'set_window_context_binding',
      input: { windowId: 'win_1', symbol: 'BTC' },
    }).workspace
    // "Switch everything to SOL."
    workspace = applyToolCall(workspace, {
      name: 'set_workspace_context',
      input: { symbol: 'SOL' },
    }).workspace

    const symbols = workspace.windows.map((w) => resolveWindowContext(w, workspace).symbol)
    expect(symbols).toEqual(['BTC', 'SOL', 'SOL'])
  })

  it('Scenario E: name the workspace for saving', () => {
    const workspace = workspaceWith({ type: 'chart' })
    const outcome = applyToolCall(workspace, {
      name: 'rename_workspace',
      input: { name: 'Squeeze Watch' },
    })
    expectOk(outcome.result)
    expect(outcome.workspace.name).toBe('Squeeze Watch')
  })
})

/* ------------------------------------------------------------------ titles */

describe('a header may not lie about what it shows', () => {
  /**
   * The check reads the universe, so the suite has to load one.
   *
   * `symbolNamedIn` resolves a shouted token through `knownMarket`, which
   * answers null while the universe has not loaded — deliberately, so that a
   * cold start never reads `SOL funding and OI` as naming a market called OI
   * (`docs/design/symbol-universe.md`, section 1). Without a universe installed here
   * the rule has nothing to recognise and every title in this block is honest,
   * which is the cold-start behaviour and not the behaviour under test.
   *
   * `WATCH` is in the list on purpose and is not padding: it is an ordinary
   * English word the venue is free to list, and `accepts a title that claims
   * nothing` below writes "Squeeze watch" over it. That pair is what pins the
   * case rule — a ticker has to be SHOUTED to count — rather than leaving it to
   * a universe that happens to contain no English.
   */
  const UNIVERSE = ['BTC', 'ETH', 'SOL', 'WATCH']
  beforeEach(() => setSymbolUniverse(UNIVERSE))
  afterEach(() => setSymbolUniverse(null))

  /** A BTC funding window, honestly titled: pinned to BTC by naming it in config. */
  function honestFunding(): Workspace {
    return workspaceWith({
      type: 'derivatives',
      title: 'BTC Funding',
      config: { symbol: 'BTC', mode: 'funding' },
    })
  }

  it('creates a window whose title names the symbol it is pinned to', () => {
    const workspace = honestFunding()
    expect(workspace.windows[0]!.title).toBe('BTC Funding')
  })

  it('refuses the exact desk a live run produced', () => {
    // { title: "ETH Funding", config: { symbol: "BTC", mode: "open-interest" } }
    // — wrong asset AND wrong metric, over real market numbers.
    const before = emptyWorkspace()
    const outcome = createWindow(
      before,
      { type: 'derivatives', title: 'ETH Funding', config: { symbol: 'BTC', mode: 'open-interest' } },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
    expect(outcome.result.message).toContain('ETH Funding')
    // The workspace comes back untouched, not half-built.
    expect(outcome.workspace).toEqual(before)
  })

  it('refuses a symbol in the title of a window that FOLLOWS the desk', () => {
    const outcome = createWindow(
      emptyWorkspace(),
      { type: 'derivatives', title: 'BTC Funding', config: { mode: 'funding' } },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.message).toContain('follows the workspace')
    expect(outcome.workspace.windows).toEqual([])
  })

  it('accepts a title that claims nothing about asset or metric', () => {
    const outcome = createWindow(emptyWorkspace(), { type: 'chart', title: 'Squeeze watch' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows[0]!.title).toBe('Squeeze watch')
  })

  it('refuses a config change that would make a standing title false', () => {
    const before = honestFunding()
    const outcome = configureWindow(before, { windowId: 'win_1', config: { mode: 'open-interest' } }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result.windowId).toBe('win_1')
    expect(outcome.result.message).toContain('"open-interest" mode')
    expect(outcome.workspace).toEqual(before)
  })

  it('refuses a symbol change that would make a standing title false', () => {
    const before = honestFunding()
    const outcome = configureWindow(before, { windowId: 'win_1', config: { symbol: asSymbol('ETH') } }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.workspace).toEqual(before)
  })

  it('refuses RELEASING a titled window back to the desk — the later-invalidation case', () => {
    // "BTC Funding" is true while the window is pinned to BTC and becomes a lie
    // the moment the desk moves to SOL, with no call in between. This is the
    // header symbol picker (d503f6b) as much as the tool.
    const before = honestFunding()
    const outcome = setWindowContextBinding(before, { windowId: 'win_1', symbol: 'workspace' }, { now: T1 })
    expectFail(outcome.result)
    expect(outcome.result.message).toContain('follows the workspace')
    expect(outcome.workspace).toEqual(before)
  })

  it('refuses re-pinning a titled window to a different asset', () => {
    const before = honestFunding()
    const outcome = setWindowContextBinding(before, { windowId: 'win_1', symbol: asSymbol('ETH') }, { now: T1 })
    expectFail(outcome.result)
    // The binding it WOULD have had, not the one it has: the message describes
    // the window the call was about to produce.
    expect(outcome.result.message).toContain('pinned to ETH')
    expect(outcome.workspace).toEqual(before)
  })

  it('still releases a window whose title claims nothing', () => {
    const before = workspaceWith({ type: 'chart', title: 'Squeeze watch', config: { symbol: 'BTC' } })
    const outcome = setWindowContextBinding(before, { windowId: 'win_1', symbol: 'workspace' }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows[0]!.contextBinding.symbol).toBe('workspace')
  })

  it('moves the desk without any title check, because no admitted title can break', () => {
    const before = workspaceWith(
      { type: 'chart', title: 'Squeeze watch' },
      { type: 'derivatives', title: 'BTC Funding', config: { symbol: 'BTC', mode: 'funding' } },
    )
    const outcome = setWorkspaceContext(before, { symbol: asSymbol('SOL') }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.context.symbol).toBe('SOL')
    // The following window's header claims nothing; the pinned one still holds BTC.
    expect(resolveWindowContext(outcome.workspace.windows[0]!, outcome.workspace).symbol).toBe('SOL')
    expect(resolveWindowContext(outcome.workspace.windows[1]!, outcome.workspace).symbol).toBe('BTC')
  })

  it('lets compare_symbol pin a titled incumbent, because pinning only widens the claim', () => {
    const before = workspaceWith({ type: 'chart', title: 'Squeeze watch' }, { type: 'positions' })
    const outcome = compareSymbol(before, { symbol: asSymbol('ETH'), types: ['chart'] }, { now: T1 })
    expectOk(outcome.result)
    expect(outcome.workspace.windows[0]!.contextBinding.symbol).toBe('BTC')
    expect(outcome.workspace.windows[0]!.title).toBe('Squeeze watch')
  })

  it('reaches the model through applyToolCall with the window named', () => {
    const before = honestFunding()
    const outcome = applyToolCall(
      before,
      { name: 'configure_window', input: { windowId: 'win_1', config: { symbol: 'SOL' } } },
      { now: T1 },
    )
    expectFail(outcome.result)
    expect(outcome.result.error).toBe('INVALID_ARGUMENTS')
    expect(outcome.result.windowId).toBe('win_1')
    expect(outcome.workspace).toEqual(before)
  })
})
