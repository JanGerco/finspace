import { useRef } from 'react'
import type { JSX } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { workspaceWith } from '@shared/workspace/test-support'
import type { CreateWindowInput } from '@shared/workspace'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { MoveOverlay, useWindowMove } from './WindowMove'

const store = (): ReturnType<typeof useWorkspaceStore.getState> => useWorkspaceStore.getState()

const WIDTH = 1200
const ROW_HEIGHT = 20
const MARGIN: [number, number] = [8, 8]

/**
 * The frame, reduced to what the gesture needs: a host to measure against and
 * one header per window. happy-dom reports every rect as zero, so client
 * coordinates ARE grid coordinates here, which is what makes the arithmetic
 * below readable.
 */
function Harness(): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const windows = useWorkspaceStore((st) => st.workspace.windows)
  const move = useWindowMove({ hostRef, width: WIDTH, rowHeight: ROW_HEIGHT, margin: MARGIN })

  return (
    <div ref={hostRef} data-testid="host">
      {windows.map((window) => (
        <div
          key={window.id}
          className="win-head"
          data-testid={`head-${window.id}`}
          data-moving={move.movingId === window.id || undefined}
          data-target={move.targetId === window.id || undefined}
          onPointerDown={(event) => move.start(window.id, event)}
        />
      ))}
      <MoveOverlay move={move} />
    </div>
  )
}

function desk(...specs: CreateWindowInput[]): void {
  store().replaceWorkspace(workspaceWith(...specs))
}

/** The desk in the screenshot: a full-height chart, a column of two beside it. */
function chartAndColumn(): void {
  desk(
    { type: 'chart', position: { x: 0, y: 0, w: 8, h: 20 } },
    { type: 'trades', position: { x: 8, y: 0, w: 4, h: 10 } },
    { type: 'market-stats', position: { x: 8, y: 10, w: 4, h: 10 } },
  )
}

function ids(): string[] {
  return store().workspace.windows.map((window) => window.id)
}

function positions(): { x: number; y: number; w: number; h: number }[] {
  return store().workspace.windows.map((window) => window.position)
}

/* Grid pixels, from the same arithmetic the grid draws with: a column is
   92.67px and a column plus its gutter is 100.67px; a row plus its gutter is
   28px. The middles below are the centre of each window. */
const TRADES_MIDDLE = { clientX: 1002, clientY: 136 }
/* Just inside the left wall of the chart, halfway down it. Nearest wall: left,
   by a distance nothing else comes close to. */
const CHART_LEFT_EDGE = { clientX: 20, clientY: 276 }

beforeEach(chartAndColumn)

describe('moving a window', () => {
  it('carries a ghost and leaves the window in its slot until the drop', () => {
    render(<Harness />)
    fireEvent.pointerDown(screen.getByTestId(`head-${ids()[0]}`), { clientX: 40, clientY: 6 })

    expect(screen.getByTestId('move-ghost')).toBeTruthy()
    expect(screen.getByTestId(`head-${ids()[0]}`).hasAttribute('data-moving')).toBe(true)
    // Nothing has moved yet — a drop that changes nothing must have nothing to
    // undo, so the desk does not shift while the pointer is still down.
    expect(positions()[0]).toEqual({ x: 0, y: 0, w: 8, h: 20 })
  })

  it('swaps the two windows when the drop lands in the middle of one', () => {
    render(<Harness />)
    const [chart, trades] = ids()

    fireEvent.pointerDown(screen.getByTestId(`head-${chart}`), { clientX: 40, clientY: 6 })
    fireEvent.pointerMove(document, TRADES_MIDDLE)
    expect(screen.getByTestId('move-target')).toBeTruthy()
    expect(screen.getByTestId(`head-${trades}`).hasAttribute('data-target')).toBe(true)

    fireEvent.pointerUp(document, TRADES_MIDDLE)

    expect(positions()[0]).toEqual({ x: 8, y: 0, w: 4, h: 10 })
    expect(positions()[1]).toEqual({ x: 0, y: 0, w: 8, h: 20 })
    // The third window never moved: a swap is two windows, not a reflow.
    expect(positions()[2]).toEqual({ x: 8, y: 10, w: 4, h: 10 })
    expect(screen.queryByTestId('move-ghost')).toBeNull()
  })

  // What the edge bands are FOR: with every seat on the desk taken, swapping
  // can reorder a desk but never regroup one.
  it('cuts a window in half when the drop lands on its edge', () => {
    render(<Harness />)
    const [chart, trades, stats] = ids()

    fireEvent.pointerDown(screen.getByTestId(`head-${stats}`), { clientX: 812, clientY: 286 })
    fireEvent.pointerMove(document, CHART_LEFT_EDGE)
    expect(screen.getByTestId('move-target').getAttribute('data-kind')).toBe('insert')
    expect(screen.getByTestId(`head-${chart}`).hasAttribute('data-target')).toBe(true)

    fireEvent.pointerUp(document, CHART_LEFT_EDGE)

    // The chart gave up its left half and the stats window is standing in it.
    const after = new Map(ids().map((id, i) => [id, positions()[i]!]))
    expect(after.get(stats)).toEqual({ x: 0, y: 0, w: 4, h: 20 })
    expect(after.get(chart)).toEqual({ x: 4, y: 0, w: 4, h: 20 })
    // Nobody else paid for it: the room came out of the window that was
    // dropped on and out of nothing else.
    expect(after.get(trades)).toEqual({ x: 8, y: 0, w: 4, h: 10 })
  })

  // A half nothing can stand in is a half that must not light up, for the same
  // reason a swap that would shrink a chart never does.
  it('offers no insert where the half would be under a minimum', () => {
    desk(
      { type: 'chart', position: { x: 0, y: 0, w: 9, h: 20 } },
      { type: 'orderbook', position: { x: 9, y: 0, w: 3, h: 20 } },
    )
    render(<Harness />)
    const before = positions()

    // The left edge of the order book: half of three columns is one, and a
    // chart needs rather more than that.
    fireEvent.pointerDown(screen.getByTestId(`head-${ids()[0]}`), { clientX: 40, clientY: 6 })
    fireEvent.pointerMove(document, { clientX: 915, clientY: 276 })

    expect(screen.queryByTestId('move-target')).toBeNull()
    fireEvent.pointerUp(document, { clientX: 915, clientY: 276 })
    expect(positions()).toEqual(before)
  })

  it('moves a window onto free cells, where it settles rather than where it was let go', () => {
    // A hole beside the stats window, the size of the stats window.
    desk(
      { type: 'chart', position: { x: 0, y: 0, w: 6, h: 20 } },
      { type: 'trades', position: { x: 6, y: 0, w: 6, h: 10 } },
      { type: 'market-stats', position: { x: 6, y: 10, w: 3, h: 10 } },
    )
    render(<Harness />)
    const [, , stats] = ids()

    // Grab the stats window by its top-left corner and carry it into the hole
    // at column 9.
    fireEvent.pointerDown(screen.getByTestId(`head-${stats}`), { clientX: 604, clientY: 280 })
    fireEvent.pointerMove(document, { clientX: 906, clientY: 286 })
    expect(screen.getByTestId('move-target').getAttribute('data-kind')).toBe('place')

    fireEvent.pointerUp(document, { clientX: 906, clientY: 286 })
    expect(positions()[2]).toEqual({ x: 9, y: 10, w: 3, h: 10 })
  })

  it('changes nothing when the drop lands where the window already is', () => {
    desk({ type: 'chart', position: { x: 0, y: 0, w: 6, h: 10 } })
    render(<Harness />)
    const before = positions()

    fireEvent.pointerDown(screen.getByTestId(`head-${ids()[0]}`), { clientX: 40, clientY: 6 })
    fireEvent.pointerMove(document, { clientX: 44, clientY: 10 })
    expect(screen.queryByTestId('move-target')).toBeNull()
    expect(screen.getByTestId('move-ghost').hasAttribute('data-armed')).toBe(false)

    fireEvent.pointerUp(document, { clientX: 44, clientY: 10 })
    expect(positions()).toEqual(before)
  })

  it('abandons the move on escape', () => {
    render(<Harness />)
    const before = positions()

    fireEvent.pointerDown(screen.getByTestId(`head-${ids()[0]}`), { clientX: 40, clientY: 6 })
    fireEvent.pointerMove(document, TRADES_MIDDLE)
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.queryByTestId('move-ghost')).toBeNull()
    fireEvent.pointerUp(document, TRADES_MIDDLE)
    expect(positions()).toEqual(before)
  })

  // A swap gives each window the OTHER's rectangle, so a pair that cannot both
  // fit must never light up — the alternative is a chart rendered at three
  // columns, or an error at the end of a gesture that looked fine.
  it('never offers a swap that would leave a window under its minimum', () => {
    desk(
      { type: 'chart', position: { x: 0, y: 0, w: 9, h: 20 } },
      { type: 'orderbook', position: { x: 9, y: 0, w: 3, h: 20 } },
    )
    render(<Harness />)
    const before = positions()

    // The middle of the order book: 9 columns in is 906px, and it is 3 wide.
    fireEvent.pointerDown(screen.getByTestId(`head-${ids()[0]}`), { clientX: 40, clientY: 6 })
    fireEvent.pointerMove(document, { clientX: 1050, clientY: 276 })

    expect(screen.queryByTestId('move-target')).toBeNull()
    fireEvent.pointerUp(document, { clientX: 1050, clientY: 276 })
    expect(positions()).toEqual(before)
  })
})
