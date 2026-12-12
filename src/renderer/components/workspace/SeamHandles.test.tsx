import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { GRID_COLS, GRID_VIEWPORT_ROWS } from '@shared/workspace'
import { workspaceWith } from '@shared/workspace/test-support'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { SeamHandles } from './SeamHandles'

const store = (): ReturnType<typeof useWorkspaceStore.getState> => useWorkspaceStore.getState()

/** 1200px of grid: twelve columns of 92.67px with eleven 8px gutters between
 *  them, so one column plus its gutter is 100.67px. The drags below move in
 *  round hundreds, which is one column a step with room to spare either side. */
const WIDTH = 1200
const ROW_HEIGHT = 20
const MARGIN: [number, number] = [8, 8]

/** The desk in the bug report: a full-height chart, a column of two beside it. */
function chartAndColumn(): void {
  const built = workspaceWith(
    { type: 'chart', position: { x: 0, y: 0, w: 8, h: 20 } },
    { type: 'trades', position: { x: 8, y: 0, w: 4, h: 10 } },
    { type: 'market-stats', position: { x: 8, y: 10, w: 4, h: 10 } },
  )
  store().replaceWorkspace(built)
}

function renderSeams(): void {
  render(
    <SeamHandles width={WIDTH} rowHeight={ROW_HEIGHT} margin={MARGIN} onDragChange={vi.fn()} />,
  )
}

function positions(): { x: number; y: number; w: number; h: number }[] {
  return store().workspace.windows.map((window) => window.position)
}

beforeEach(chartAndColumn)

describe('dragging a wall', () => {
  it('offers a handle for each wall, and none for the outside edges', () => {
    renderSeams()
    expect(screen.getByTestId('seam-x-0-20')).toBeTruthy()
    expect(screen.getByTestId('seam-y-8-12')).toBeTruthy()
    expect(screen.getAllByRole('separator')).toHaveLength(2)
  })

  it('sits in the gutter, covering no window content', () => {
    renderSeams()
    const seam = screen.getByTestId('seam-x-0-20')

    // The wall stands where column 8 begins, and occupies the 8px gutter in
    // front of it — the same arithmetic the grid places its items with.
    const colWidth = (WIDTH - MARGIN[0] * (GRID_COLS - 1)) / GRID_COLS
    expect(parseFloat(seam.style.left)).toBeCloseTo((colWidth + MARGIN[0]) * 8 - MARGIN[0], 3)
    expect(seam.style.width).toBe('8px')
  })

  it('moves both sides together and leaves no blank space', () => {
    renderSeams()
    const seam = screen.getByTestId('seam-x-0-20')

    fireEvent.pointerDown(seam, { pointerId: 1, clientX: 796, clientY: 200 })
    fireEvent.pointerMove(seam, { pointerId: 1, clientX: 596, clientY: 200 })
    fireEvent.pointerUp(seam, { pointerId: 1, clientX: 596, clientY: 200 })

    // Two columns left: the chart gives up two, the column beside it takes them.
    expect(positions()).toEqual([
      { x: 0, y: 0, w: 6, h: 20 },
      { x: 6, y: 0, w: 6, h: 10 },
      { x: 6, y: 10, w: 6, h: 10 },
    ])
    const covered = positions().reduce((total, p) => total + p.w * p.h, 0)
    expect(covered).toBe(GRID_COLS * GRID_VIEWPORT_ROWS)
  })

  it('follows the pointer across several steps of one gesture', () => {
    renderSeams()
    const seam = screen.getByTestId('seam-x-0-20')

    fireEvent.pointerDown(seam, { pointerId: 1, clientX: 796, clientY: 200 })
    fireEvent.pointerMove(seam, { pointerId: 1, clientX: 696, clientY: 200 })
    expect(positions()[0]!.w).toBe(7)
    fireEvent.pointerMove(seam, { pointerId: 1, clientX: 496, clientY: 200 })
    expect(positions()[0]!.w).toBe(5)
    // Back towards where it started — a drag is not a ratchet.
    fireEvent.pointerMove(seam, { pointerId: 1, clientX: 896, clientY: 200 })
    expect(positions()[0]!.w).toBe(9)
    fireEvent.pointerUp(seam, { pointerId: 1, clientX: 896, clientY: 200 })
  })

  it('stops at the minimum rather than pushing a window under it', () => {
    renderSeams()
    const seam = screen.getByTestId('seam-x-0-20')

    fireEvent.pointerDown(seam, { pointerId: 1, clientX: 796, clientY: 200 })
    fireEvent.pointerMove(seam, { pointerId: 1, clientX: 0, clientY: 200 })
    fireEvent.pointerUp(seam, { pointerId: 1, clientX: 0, clientY: 200 })

    expect(positions()[0]!.w).toBe(4)
    expect(positions()[1]!).toMatchObject({ x: 4, w: 8 })
  })

  it('drags the wall inside the column without touching the chart', () => {
    renderSeams()
    const seam = screen.getByTestId('seam-y-8-12')

    // One row plus its gutter is 28px.
    fireEvent.pointerDown(seam, { pointerId: 1, clientX: 900, clientY: 284 })
    fireEvent.pointerMove(seam, { pointerId: 1, clientX: 900, clientY: 340 })
    fireEvent.pointerUp(seam, { pointerId: 1, clientX: 900, clientY: 340 })

    expect(positions()[0]).toEqual({ x: 0, y: 0, w: 8, h: 20 })
    expect(positions()[1]).toEqual({ x: 8, y: 0, w: 4, h: 12 })
    expect(positions()[2]).toEqual({ x: 8, y: 12, w: 4, h: 8 })
  })

  // The flash marks what changed. A wall dragged twenty steps would restart it
  // twenty times, which is noise where the change is already under the cursor.
  it('does not flash the windows it is dragging', () => {
    renderSeams()
    const seam = screen.getByTestId('seam-x-0-20')
    fireEvent.pointerDown(seam, { pointerId: 1, clientX: 796, clientY: 200 })
    fireEvent.pointerMove(seam, { pointerId: 1, clientX: 696, clientY: 200 })
    expect(store().highlighted).toEqual([])
  })

  it('draws nothing at all before the grid has been measured', () => {
    render(
      <SeamHandles width={0} rowHeight={ROW_HEIGHT} margin={MARGIN} onDragChange={vi.fn()} />,
    )
    expect(screen.queryByTestId('seam-layer')).toBeNull()
  })
})
