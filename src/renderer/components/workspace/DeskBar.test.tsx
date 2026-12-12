import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MAX_WINDOWS } from '@shared/workspace'
import { emptyWorkspace, workspaceWith } from '@shared/workspace/test-support'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { DeskBar } from './DeskBar'
import { asSymbol } from '@shared/primitives'
import { setSymbolUniverse } from '@shared/symbol-universe'

const store = (): ReturnType<typeof useWorkspaceStore.getState> => useWorkspaceStore.getState()

/** The bar carries `WorkspaceSymbolSwitch`, whose quick row is the busiest
 *  three of the universe — so the bar needs one installed or it offers only
 *  the market the desk is already on. */
const UNIVERSE = ['BTC', 'ETH', 'SOL', 'HYPE', 'SUI']

beforeEach(() => {
  setSymbolUniverse(UNIVERSE)
  store().replaceWorkspace(emptyWorkspace())
})

afterEach(() => setSymbolUniverse(null))

describe('adding a window by hand', () => {
  it('offers every window type the agent can create', () => {
    render(<DeskBar />)
    fireEvent.click(screen.getByTestId('add-window'))

    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      'Chart',
      'Market Stats',
      'Positions',
      'Order Book',
      'Derivatives',
      'Time & Sales',
    ])
  })

  it('creates the picked type through the same reducer the agent uses', () => {
    render(<DeskBar />)
    fireEvent.click(screen.getByTestId('add-window'))
    fireEvent.click(screen.getByTestId('add-window-option-orderbook'))

    const windows = store().workspace.windows
    expect(windows).toHaveLength(1)
    expect(windows[0].type).toBe('orderbook')
    // Attribution is the only thing that separates this from an agent call.
    expect(windows[0].createdBy).toBe('user')
    expect(store().lastResult?.ok).toBe(true)
  })

  it('leaves the new window following the desk rather than pinned to today', () => {
    store().replaceWorkspace({ ...emptyWorkspace(), context: { symbol: asSymbol('ETH'), venue: 'hyperliquid', timeframe: '15m' } })
    render(<DeskBar />)
    fireEvent.click(screen.getByTestId('add-window'))
    fireEvent.click(screen.getByTestId('add-window-option-chart'))

    // A hand-added window that pinned itself to the current symbol would
    // silently opt out of "switch everything to SOL" forever after.
    expect(store().workspace.windows[0].contextBinding.symbol).toBe('workspace')
  })

  it('places it without the caller computing geometry', () => {
    render(<DeskBar />)
    fireEvent.click(screen.getByTestId('add-window'))
    fireEvent.click(screen.getByTestId('add-window-option-chart'))
    fireEvent.click(screen.getByTestId('add-window'))
    fireEvent.click(screen.getByTestId('add-window-option-chart'))

    const [first, second] = store().workspace.windows
    expect(first.position).not.toEqual(second.position)
  })

  it('carries the desk symbol where the eye already is', () => {
    render(<DeskBar />)
    fireEvent.click(screen.getByTestId('symbol-switch-SOL'))
    expect(store().workspace.context.symbol).toBe('SOL')
  })

  // Click SOL, watch a window stay on BTC, read it as a bug. Saying how many
  // windows hold their own symbol is what keeps that from happening.
  it('says how many windows will not follow', () => {
    store().replaceWorkspace(workspaceWith({ type: 'chart' }, { type: 'orderbook' }))
    const { rerender } = render(<DeskBar />)
    expect(screen.queryByTestId('pinned-count')).toBeNull()

    act(() => store().setWindowContextBinding({ windowId: store().workspace.windows[0].id, symbol: asSymbol('ETH') }))
    rerender(<DeskBar />)
    expect(screen.getByTestId('pinned-count').textContent).toBe('1 pinned')
  })

  it('states the ceiling instead of running into it', () => {
    const full = workspaceWith(...Array.from({ length: MAX_WINDOWS }, () => ({ type: 'chart' as const })))
    store().replaceWorkspace(full)
    render(<DeskBar />)

    const trigger = screen.getByTestId('add-window')
    expect(trigger.hasAttribute('disabled')).toBe(true)
    expect(trigger.getAttribute('title')).toContain('full')
    expect(screen.getByTestId('window-count').textContent).toBe(
      `${MAX_WINDOWS} / ${MAX_WINDOWS} windows`,
    )
  })
})
