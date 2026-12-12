import type { JSX } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { isSymbolPinned, resolveWindowContext } from '@shared/workspace'
import { workspaceWith } from '@shared/workspace/test-support'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import {
  WindowSymbolPicker,
  WindowTimeframePicker,
  WorkspaceSymbolSwitch,
  WorkspaceTimeframePicker,
} from './ContextPickers'
import { asSymbol } from '@shared/primitives'
import { setSymbolUniverse } from '@shared/symbol-universe'

const store = (): ReturnType<typeof useWorkspaceStore.getState> => useWorkspaceStore.getState()

/** The chart is first, the order book second — both following the desk. */
function seed(): void {
  store().replaceWorkspace(workspaceWith({ type: 'chart' }, { type: 'orderbook' }))
}

function windowAt(index: number): ReturnType<typeof store>['workspace']['windows'][number] {
  return store().workspace.windows[index]
}

/** Wired the way WorkspaceGrid wires it — resolved context in, live store
 *  underneath — so what the trigger says is what the desk would show. */
function LiveSymbolPicker({ index }: { index: number }): JSX.Element {
  const workspace = useWorkspaceStore((st) => st.workspace)
  const window = workspace.windows[index]
  return (
    <WindowSymbolPicker
      window={window}
      resolved={resolveWindowContext(window, workspace)}
      pinned={isSymbolPinned(window)}
    />
  )
}

function LiveTimeframePicker({ index }: { index: number }): JSX.Element {
  const workspace = useWorkspaceStore((st) => st.workspace)
  const window = workspace.windows[index]
  return (
    <WindowTimeframePicker window={window} resolved={resolveWindowContext(window, workspace)} />
  )
}

/**
 * The venue listing, busiest first.
 *
 * Both pickers read the universe rather than a constant now: the desk switch is
 * `commonSymbols(3)` plus wherever the desk already is, and the window picker
 * searches. A suite that installs none gets a switch holding only the desk's
 * own market — which is the honest cold-start row and not what these assert.
 *
 * Six long, so the three-button row is a cap the venue exceeds rather than a
 * list it happens to equal.
 */
const UNIVERSE = ['BTC', 'ETH', 'SOL', 'HYPE', 'SUI', 'kPEPE']

beforeEach(() => {
  setSymbolUniverse(UNIVERSE)
  seed()
})

afterEach(() => setSymbolUniverse(null))

describe('the desk timeframe', () => {
  it('sets the interval every following chart draws', () => {
    render(<WorkspaceTimeframePicker />)
    fireEvent.click(screen.getByTestId('workspace-timeframe'))
    fireEvent.click(screen.getByTestId('workspace-timeframe-option-4h'))

    expect(store().workspace.context.timeframe).toBe('4h')
    expect(resolveWindowContext(windowAt(0), store().workspace).timeframe).toBe('4h')
  })
})

describe('the desk symbol', () => {
  it('puts every asset on screen without a click', () => {
    render(<WorkspaceSymbolSwitch />)
    const options = screen.getAllByRole('radio')
    expect(options.map((el) => el.textContent)).toEqual(['BTC', 'ETH', 'SOL'])
    expect(screen.getByTestId('symbol-switch-BTC').getAttribute('aria-checked')).toBe('true')
  })

  it('moves the whole desk in one click, and every window that follows it', () => {
    render(<WorkspaceSymbolSwitch />)
    fireEvent.click(screen.getByTestId('symbol-switch-ETH'))

    expect(store().workspace.context.symbol).toBe('ETH')
    expect(screen.getByTestId('symbol-switch-ETH').getAttribute('aria-checked')).toBe('true')
    expect(screen.getByTestId('symbol-switch-BTC').getAttribute('aria-checked')).toBe('false')
    for (const window of store().workspace.windows) {
      expect(resolveWindowContext(window, store().workspace).symbol).toBe('ETH')
    }
  })

  it('leaves a pinned window where it is', () => {
    store().setWindowContextBinding({ windowId: windowAt(0).id, symbol: asSymbol('BTC') })
    render(<WorkspaceSymbolSwitch />)
    fireEvent.click(screen.getByTestId('symbol-switch-SOL'))

    expect(resolveWindowContext(windowAt(0), store().workspace).symbol).toBe('BTC')
    expect(resolveWindowContext(windowAt(1), store().workspace).symbol).toBe('SOL')
  })
})

describe('one window’s symbol', () => {
  it('pins the window and leaves the rest of the desk alone', () => {
    render(<LiveSymbolPicker index={0} />)
    fireEvent.click(screen.getByTestId(`window-symbol-${windowAt(0).id}`))
    fireEvent.click(screen.getByTestId(`window-symbol-${windowAt(0).id}-option-ETH`))

    expect(windowAt(0).contextBinding.symbol).toBe('ETH')
    expect(windowAt(1).contextBinding.symbol).toBe('workspace')
    // The desk itself did not move — pinning one window is not a desk change.
    expect(store().workspace.context.symbol).toBe('BTC')
  })

  it('holds the pinned window while the desk moves under it', () => {
    render(<LiveSymbolPicker index={0} />)
    const trigger = screen.getByTestId(`window-symbol-${windowAt(0).id}`)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByTestId(`window-symbol-${windowAt(0).id}-option-ETH`))

    act(() => store().setWorkspaceContext({ symbol: asSymbol('SOL') }))

    expect(resolveWindowContext(windowAt(0), store().workspace).symbol).toBe('ETH')
    expect(resolveWindowContext(windowAt(1), store().workspace).symbol).toBe('SOL')
    expect(trigger.textContent).toContain('ETH')
  })

  it('offers following as a choice, not only as an unpin', () => {
    render(<LiveSymbolPicker index={0} />)
    const id = windowAt(0).id
    fireEvent.click(screen.getByTestId(`window-symbol-${id}`))
    fireEvent.click(screen.getByTestId(`window-symbol-${id}-option-ETH`))
    fireEvent.click(screen.getByTestId(`window-symbol-${id}`))
    fireEvent.click(screen.getByTestId(`window-symbol-${id}-option-workspace`))

    expect(windowAt(0).contextBinding.symbol).toBe('workspace')
    expect(resolveWindowContext(windowAt(0), store().workspace).symbol).toBe('BTC')
  })

  it('says where the desk is, so following is not a blind choice', () => {
    render(<LiveSymbolPicker index={0} />)
    fireEvent.click(screen.getByTestId(`window-symbol-${windowAt(0).id}`))

    const follow = screen.getByTestId(`window-symbol-${windowAt(0).id}-option-workspace`)
    expect(follow.textContent).toContain('Follow workspace')
    expect(follow.textContent).toContain('BTC')
  })
})

describe('one chart’s timeframe', () => {
  it('pins the interval it is asked for', () => {
    render(<LiveTimeframePicker index={0} />)
    const id = windowAt(0).id
    fireEvent.click(screen.getByTestId(`window-timeframe-${id}`))
    fireEvent.click(screen.getByTestId(`window-timeframe-${id}-option-1m`))

    expect(windowAt(0).contextBinding.timeframe).toBe('1m')
    act(() => store().setWorkspaceContext({ timeframe: '1d' }))
    expect(resolveWindowContext(windowAt(0), store().workspace).timeframe).toBe('1m')
  })

  // A chart created as {timeframe:'15m'} with no binding reads 15m and ignores
  // the desk (context.ts, rule 3). Marking "follow" there would describe a
  // window that is not following.
  it('marks what the window resolves through, not what its binding says', () => {
    store().replaceWorkspace(workspaceWith({ type: 'chart', config: { timeframe: '15m' } }))
    render(<LiveTimeframePicker index={0} />)
    const id = windowAt(0).id
    fireEvent.click(screen.getByTestId(`window-timeframe-${id}`))

    expect(screen.getByTestId(`window-timeframe-${id}-option-15m`).getAttribute('aria-checked')).toBe(
      'true',
    )
    expect(
      screen.getByTestId(`window-timeframe-${id}-option-workspace`).getAttribute('aria-checked'),
    ).toBe('false')
  })
})
