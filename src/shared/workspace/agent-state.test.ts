import { describe, expect, it } from 'vitest'
import {
  arrangeWorkspace,
  createDefaultWorkspace,
  getAgentWorkspaceState,
  setWorkspaceContext,
} from './index'
import { T0, T1, workspaceWith } from './test-support'
import { asSymbol } from '../primitives'

const desk = arrangeWorkspace(
  workspaceWith(
    { type: 'chart' },
    { type: 'chart', config: { symbol: 'ETH', timeframe: '1h' } },
    { type: 'derivatives', config: { mode: 'funding' } },
    { type: 'orderbook', config: { depth: 40 } },
    { type: 'trades' },
  ),
  { primaryWindowId: 'win_1' },
  { now: T0 },
).workspace

describe('getAgentWorkspaceState', () => {
  const state = getAgentWorkspaceState(desk)

  it('carries the context the model reasons about', () => {
    expect(state.context).toEqual({ symbol: 'BTC', venue: 'hyperliquid', timeframe: '15m' })
    expect(state.grid).toEqual({ cols: 12 })
    expect(state.name).toBe('Test Desk')
  })

  it('reports resolved symbols, not raw config', () => {
    const bySymbol = Object.fromEntries(state.windows.map((w) => [w.id, w.symbol]))
    expect(bySymbol).toMatchObject({ win_1: 'BTC', win_2: 'ETH', win_3: 'BTC', win_4: 'BTC' })
  })

  it('follows the workspace when the workspace moves', () => {
    const next = getAgentWorkspaceState(
      setWorkspaceContext(desk, { symbol: asSymbol('SOL') }, { now: T1 }).workspace,
    )
    const bySymbol = Object.fromEntries(next.windows.map((w) => [w.id, w.symbol]))
    expect(bySymbol).toMatchObject({ win_1: 'SOL', win_2: 'ETH', win_3: 'SOL' })
  })

  it('says whether each window is pinned, so "keep that one fixed" is answerable', () => {
    const bySource = Object.fromEntries(state.windows.map((w) => [w.id, w.symbolSource]))
    expect(bySource).toEqual({
      win_1: 'workspace',
      win_2: 'pinned',
      win_3: 'workspace',
      win_4: 'workspace',
      win_5: 'workspace',
    })
  })

  it('gives charts a timeframe and nothing else one', () => {
    const byId = new Map(state.windows.map((w) => [w.id, w]))
    expect(byId.get('win_1')!.timeframe).toBe('15m')
    expect(byId.get('win_2')!.timeframe).toBe('1h')
    expect(byId.get('win_3')!.timeframe).toBeUndefined()
    expect(byId.get('win_4')!.timeframe).toBeUndefined()
  })

  it('reports a resolved symbol for every window, including the tape', () => {
    const tape = state.windows.find((w) => w.type === 'trades')!
    expect(tape.symbol).toBe('BTC')
  })

  it('titles windows so "the funding window" resolves to an id', () => {
    const funding = state.windows.find((w) => w.title.includes('Funding'))
    expect(funding?.id).toBe('win_3')
  })

  it('reports only the settings that distinguish two windows of a type', () => {
    const byId = new Map(state.windows.map((w) => [w.id, w]))
    expect(byId.get('win_4')!.settings).toEqual({ depth: 40 })
    expect(byId.get('win_3')!.settings).toEqual({ mode: 'funding' })
    expect(byId.get('win_1')!.settings).toBeUndefined()
  })

  it('labels regions so "the bottom-right chart" resolves', () => {
    // Primary + sidebar across the top, a row of three below the fold.
    expect(Object.fromEntries(state.windows.map((w) => [w.id, w.region]))).toEqual({
      win_1: 'top-left',
      win_2: 'top-right',
      win_3: 'bottom-left',
      win_4: 'bottom',
      win_5: 'bottom-right',
    })
  })

  it('calls a window spanning the grid full-width', () => {
    const single = getAgentWorkspaceState(
      arrangeWorkspace(workspaceWith({ type: 'chart' }), {}, { now: T0 }).workspace,
    )
    expect(single.windows[0]!.region).toBe('full-width')
  })

  it('drops a qualifier the window does not earn — a full-height column is just "left"', () => {
    const state = getAgentWorkspaceState(createDefaultWorkspace({ id: 'ws_x', now: T0 }))
    expect(state.windows.map((w) => w.region)).toEqual(['left', 'top-right', 'bottom-right'])
  })

  it('stays trimmed — no createdBy, createdAt, or binding internals', () => {
    const serialized = JSON.stringify(state)
    expect(serialized).not.toContain('createdBy')
    expect(serialized).not.toContain('createdAt')
    expect(serialized).not.toContain('contextBinding')
    expect(serialized).not.toContain('schemaVersion')
  })

  it('is small enough to re-send every turn', () => {
    // Guard rail, not a benchmark: a full desk should cost a few hundred tokens,
    // not a few thousand. If this trips, something untrimmed crept in.
    const full = createDefaultWorkspace({ id: 'ws_x', now: T0 })
    expect(JSON.stringify(getAgentWorkspaceState(full)).length).toBeLessThan(1200)
  })

  it('does not carry the account address', () => {
    // The wallet is app state, and the model has no use for the string anyway:
    // whether an account is connected reaches it through the system prompt, so
    // re-sending a public identifier on every turn would be rent for nothing.
    expect(Object.keys(state.context).sort()).toEqual(['symbol', 'timeframe', 'venue'])
  })
})
