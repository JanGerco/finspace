import { describe, expect, it } from 'vitest'
import {
  enforceMinimumSize,
  findSlot,
  fitsGrid,
  generateLayout,
  GRID_COLS,
  GRID_VIEWPORT_ROWS,
  findSeams,
  isOverlapFree,
  LAYOUT_TEMPLATES,
  moveSeam,
  seamPosition,
  settlePosition,
  splitSlot,
  MIN_WINDOW_SIZE,
  resolveOverlaps,
  templateSlots,
  tileLayout,
  type FinancialWindow,
  type WindowPosition,
} from './index'
// Straight from the module under test rather than the barrel: `deskRows` is new
// and `index.ts` is being edited by another track right now.
import { deskRows } from './layout'
import type { FinancialWindowType } from './index'
import { workspaceWith } from './test-support'

function charts(n: number): FinancialWindow[] {
  return workspaceWith(...Array.from({ length: n }, () => ({ type: 'chart' as const }))).windows
}

function positions(windows: readonly FinancialWindow[]): WindowPosition[] {
  return windows.map((w) => w.position)
}

describe('layout patterns', () => {
  it('1 window: full', () => {
    expect(positions(generateLayout(charts(1)))).toEqual([{ x: 0, y: 0, w: 12, h: 20 }])
  })

  it('2 windows: 70/30', () => {
    expect(positions(generateLayout(charts(2)))).toEqual([
      { x: 0, y: 0, w: 8, h: 20 },
      { x: 8, y: 0, w: 4, h: 20 },
    ])
  })

  it('3 windows: large primary + two stacked secondary', () => {
    expect(positions(generateLayout(charts(3)))).toEqual([
      { x: 0, y: 0, w: 8, h: 20 },
      { x: 8, y: 0, w: 4, h: 10 },
      { x: 8, y: 10, w: 4, h: 10 },
    ])
  })

  it('4 windows: primary + right sidebar + bottom strip', () => {
    expect(positions(generateLayout(charts(4)))).toEqual([
      { x: 0, y: 0, w: 8, h: 14 },
      { x: 8, y: 0, w: 4, h: 14 },
      { x: 0, y: 14, w: 6, h: 6 },
      { x: 6, y: 14, w: 6, h: 6 },
    ])
  })

  it('5 windows: primary + sidebar + a row of three', () => {
    expect(positions(generateLayout(charts(5)))).toEqual([
      { x: 0, y: 0, w: 8, h: 12 },
      { x: 8, y: 0, w: 4, h: 12 },
      { x: 0, y: 12, w: 4, h: 8 },
      { x: 4, y: 12, w: 4, h: 8 },
      { x: 8, y: 12, w: 4, h: 8 },
    ])
  })

  it('the last window in a partial row absorbs the remainder, keeping rows exactly 12 wide', () => {
    // 6 windows -> a row of 3 then a row of 1; 7 -> rows of 3 and 2 (6+6).
    // Seven charts: an 8-row band over two 6-row strips, which is the whole
    // 20-row viewport — so the last row starts at 14, not off the bottom.
    const seven = positions(generateLayout(charts(7)))
    const lastRow = seven.filter((p) => p.y === 14)
    expect(lastRow).toEqual([
      { x: 0, y: 14, w: 6, h: 6 },
      { x: 6, y: 14, w: 6, h: 6 },
    ])
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
    'produces no overlaps and stays on the grid for %i windows',
    (n) => {
      const laid = generateLayout(charts(n))
      expect(laid).toHaveLength(n)
      expect(isOverlapFree(laid)).toBe(true)
      for (const window of laid) expect(fitsGrid(window.position)).toBe(true)
    },
  )

  it('respects the minimum size of every window type', () => {
    const mixed = workspaceWith(
      { type: 'chart' },
      { type: 'trades' },
      { type: 'orderbook' },
      { type: 'market-stats' },
      { type: 'derivatives' },
      { type: 'positions' },
    ).windows

    for (const window of generateLayout(mixed)) {
      const min = MIN_WINDOW_SIZE[window.type]
      expect(window.position.w).toBeGreaterThanOrEqual(min.w)
      expect(window.position.h).toBeGreaterThanOrEqual(min.h)
    }
  })

  /* ------------------------------------------------ the viewport is a budget */

  // A desk taller than the viewport is not clipped — `.grid-host` scrolls — so
  // this never announced itself. It just meant most of the terminal was not on
  // screen. These are the two desks a live end-to-end run actually produced, at 28
  // and 36 rows before the budget existed.

  const REAL_SIX = [
    { type: 'chart' as const },
    { type: 'trades' as const },
    { type: 'market-stats' as const },
    { type: 'positions' as const },
    { type: 'derivatives' as const },
    { type: 'orderbook' as const },
  ]
  const REAL_NINE = [
    ...REAL_SIX,
    { type: 'chart' as const },
    { type: 'market-stats' as const },
    { type: 'derivatives' as const },
  ]

  it('fits the six-window desk the live run built (was 28 rows)', () => {
    const laid = generateLayout(workspaceWith(...REAL_SIX).windows)
    expect(deskRows(laid)).toBeLessThanOrEqual(GRID_VIEWPORT_ROWS)
  })

  it('fits the nine-window desk the live run built (was 36 rows)', () => {
    const laid = generateLayout(workspaceWith(...REAL_NINE).windows)
    expect(deskRows(laid)).toBeLessThanOrEqual(GRID_VIEWPORT_ROWS)
  })

  it('leaves no window below the fold on a realistic desk', () => {
    for (const windows of [REAL_SIX, REAL_NINE]) {
      const laid = generateLayout(workspaceWith(...windows).windows)
      const below = laid.filter((w) => w.position.y >= GRID_VIEWPORT_ROWS)
      expect(below).toEqual([])
    }
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('fits %i charts — the tallest minimum there is', (n) => {
    expect(deskRows(generateLayout(charts(n)))).toBeLessThanOrEqual(GRID_VIEWPORT_ROWS)
  })

  it('fills the viewport rather than leaving dead space below the desk', () => {
    // The budget is spent, not merely respected: a desk that fits in 14 rows of
    // a 20-row screen is wasting a third of it.
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
      expect(deskRows(generateLayout(charts(n)))).toBe(GRID_VIEWPORT_ROWS)
    }
  })

  it('overflows honestly when the minimums genuinely do not fit', () => {
    // Nine charts need three strip rows at their 6-row minimum plus a band:
    // 24 rows, and no packing makes that 20. The desk grows and scrolls — it
    // does NOT clip, and no window is pushed below its minimum to force a fit.
    const laid = generateLayout(charts(9))
    expect(deskRows(laid)).toBeGreaterThan(GRID_VIEWPORT_ROWS)
    for (const window of laid) {
      expect(window.position.h).toBeGreaterThanOrEqual(MIN_WINDOW_SIZE[window.type].h)
    }
    expect(isOverlapFree(laid)).toBe(true)
  })

  it('gives the primary band the slack the strips do not need', () => {
    // Five charts: one strip row needs 6, so the band takes the rest up to its
    // 12-row cap and the strip absorbs what is left over.
    const [primary] = positions(generateLayout(charts(5)))
    expect(primary).toEqual({ x: 0, y: 0, w: 8, h: 12 })
  })

  it('shrinks the primary band rather than pushing strips off the screen', () => {
    // Nine mixed windows: three strip rows priced at their minimums leave the
    // band at ITS minimum too. Small, but on screen.
    const laid = generateLayout(workspaceWith(...REAL_NINE).windows)
    const primary = laid[0]!
    expect(primary.position.y).toBe(0)
    expect(primary.position.h).toBeGreaterThanOrEqual(MIN_WINDOW_SIZE[primary.type].h)
    expect(deskRows(laid)).toBe(GRID_VIEWPORT_ROWS)
  })

  it('deskRows measures the bottom edge, not the tallest window', () => {
    const laid = generateLayout(charts(5))
    expect(deskRows(laid)).toBe(Math.max(...laid.map((w) => w.position.y + w.position.h)))
  })

  it('is deterministic — same input, same desk', () => {
    const windows = charts(6)
    expect(generateLayout(windows)).toEqual(generateLayout(windows))
  })

  it('returns windows in their original order, not packing order', () => {
    const windows = charts(4)
    const laid = generateLayout(windows, { primaryWindowId: 'win_4' })
    expect(laid.map((w) => w.id)).toEqual(['win_1', 'win_2', 'win_3', 'win_4'])
  })

  it('empty in, empty out', () => {
    expect(generateLayout([])).toEqual([])
  })
})

describe('layout hints — the agent ranks, the code measures', () => {
  it('gives the primary slot to the hinted window', () => {
    const laid = generateLayout(charts(3), { primaryWindowId: 'win_3' })
    const byId = new Map(laid.map((w) => [w.id, w.position]))
    expect(byId.get('win_3')).toEqual({ x: 0, y: 0, w: 8, h: 20 })
  })

  it('orders the rest by importance behind the primary', () => {
    const laid = generateLayout(charts(4), {
      primaryWindowId: 'win_4',
      importance: ['win_2', 'win_1'],
    })
    const byId = new Map(laid.map((w) => [w.id, w.position]))
    expect(byId.get('win_4')).toEqual({ x: 0, y: 0, w: 8, h: 14 })
    expect(byId.get('win_2')).toEqual({ x: 8, y: 0, w: 4, h: 14 })
    expect(byId.get('win_1')).toEqual({ x: 0, y: 14, w: 6, h: 6 })
    expect(byId.get('win_3')).toEqual({ x: 6, y: 14, w: 6, h: 6 })
  })

  it('ignores unknown ids rather than dropping the layout', () => {
    // A stale id from the model must not cost the user their desk.
    const laid = generateLayout(charts(2), {
      primaryWindowId: 'win_99',
      importance: ['win_404'],
    })
    expect(positions(laid)).toEqual([
      { x: 0, y: 0, w: 8, h: 20 },
      { x: 8, y: 0, w: 4, h: 20 },
    ])
  })
})

describe('findSlot', () => {
  it('places the first window at the origin', () => {
    expect(findSlot([], { w: 8, h: 12 })).toEqual({ x: 0, y: 0, w: 8, h: 12 })
  })

  it('fills a gap beside an existing window before growing downward', () => {
    const existing = generateLayout(charts(1)).map((w) => ({
      ...w,
      position: { x: 0, y: 0, w: 8, h: 12 },
    }))
    expect(findSlot(existing, { w: 4, h: 12 })).toEqual({ x: 8, y: 0, w: 4, h: 12 })
  })

  it('drops below everything when nothing fits alongside', () => {
    const existing = generateLayout(charts(1))
    expect(findSlot(existing, { w: 6, h: 6 })).toEqual({ x: 0, y: 20, w: 6, h: 6 })
  })

  it('never returns a rectangle that leaves the grid', () => {
    expect(fitsGrid(findSlot([], { w: 99, h: 4 }))).toBe(true)
  })

  it('never collides with what is already placed', () => {
    let windows = charts(3).map((w, i) => ({
      ...w,
      position: { x: 0, y: i * 4, w: 12, h: 4 },
    }))
    const slot = findSlot(windows, { w: 6, h: 4 })
    windows = [...windows, { ...windows[0]!, id: 'probe', position: slot }]
    expect(isOverlapFree(windows)).toBe(true)
  })
})

describe('resolveOverlaps', () => {
  function at(id: string, position: WindowPosition): FinancialWindow {
    return { ...charts(1)[0]!, id, position }
  }

  it('pushes a collided window down and leaves the priority window where it landed', () => {
    const packed = resolveOverlaps(
      [at('dragged', { x: 0, y: 0, w: 6, h: 6 }), at('other', { x: 0, y: 0, w: 6, h: 6 })],
      'dragged',
    )
    const byId = new Map(packed.map((w) => [w.id, w.position]))
    expect(byId.get('dragged')).toEqual({ x: 0, y: 0, w: 6, h: 6 })
    expect(byId.get('other')!.y).toBeGreaterThanOrEqual(6)
    expect(isOverlapFree(packed)).toBe(true)
  })

  it('compacts upward, matching react-grid-layout so nothing jumps on mount', () => {
    const packed = resolveOverlaps([at('a', { x: 0, y: 9, w: 6, h: 4 })])
    expect(packed[0]!.position.y).toBe(0)
  })

  it('preserves array order while repositioning', () => {
    const packed = resolveOverlaps([
      at('a', { x: 0, y: 8, w: 12, h: 4 }),
      at('b', { x: 0, y: 0, w: 12, h: 4 }),
    ])
    expect(packed.map((w) => w.id)).toEqual(['a', 'b'])
    expect(isOverlapFree(packed)).toBe(true)
  })

  it('resolves a three-way pile-up', () => {
    const packed = resolveOverlaps([
      at('a', { x: 0, y: 0, w: 12, h: 5 }),
      at('b', { x: 0, y: 0, w: 12, h: 5 }),
      at('c', { x: 0, y: 0, w: 12, h: 5 }),
    ])
    expect(isOverlapFree(packed)).toBe(true)
    expect(packed.map((w) => w.position.y).sort((x, y) => x - y)).toEqual([0, 5, 10])
  })
})

describe('enforceMinimumSize', () => {
  it('raises an undersized window to its type minimum', () => {
    expect(enforceMinimumSize('chart', { x: 0, y: 0, w: 1, h: 1 })).toEqual({
      x: 0,
      y: 0,
      w: MIN_WINDOW_SIZE.chart.w,
      h: MIN_WINDOW_SIZE.chart.h,
    })
  })

  it('pulls x left rather than letting the widened window spill off the grid', () => {
    const result = enforceMinimumSize('chart', { x: 11, y: 0, w: 1, h: 8 })
    expect(result.x + result.w).toBeLessThanOrEqual(GRID_COLS)
    expect(fitsGrid(result)).toBe(true)
  })

  it('leaves a window that is already large enough alone', () => {
    const position = { x: 2, y: 3, w: 8, h: 10 }
    expect(enforceMinimumSize('chart', position)).toEqual(position)
  })
})

/* ------------------------------------------------------------- templates */

/** A desk of `n` windows, cycling every type so no template gets to assume the
 *  minimums are uniform. */
const EVERY_TYPE: readonly FinancialWindowType[] = [
  'chart',
  'orderbook',
  'market-stats',
  'positions',
  'derivatives',
  'trades',
]

function mixed(n: number): FinancialWindow[] {
  return workspaceWith(
    ...Array.from({ length: n }, (_unused, i) => ({ type: EVERY_TYPE[i % EVERY_TYPE.length]! })),
  ).windows
}

function area(windows: readonly FinancialWindow[]): number {
  return windows.reduce((total, w) => total + w.position.w * w.position.h, 0)
}

const COUNTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]

describe('layout templates — the desk as a tiling', () => {
  for (const template of LAYOUT_TEMPLATES) {
    describe(template, () => {
      it('never overlaps and never leaves the twelve columns', () => {
        for (const n of COUNTS) {
          const tiled = tileLayout(mixed(n), template)
          expect(isOverlapFree(tiled)).toBe(true)
          for (const window of tiled) expect(fitsGrid(window.position)).toBe(true)
        }
      })

      it('gives every window at least its type minimum', () => {
        for (const n of COUNTS) {
          for (const window of tileLayout(mixed(n), template)) {
            const min = MIN_WINDOW_SIZE[window.type]
            expect(window.position.w).toBeGreaterThanOrEqual(min.w)
            expect(window.position.h).toBeGreaterThanOrEqual(min.h)
          }
        }
      })

      // The whole point of a template: no hole, no margin, no fold. When the
      // minimums DO fit one screen, the windows cover it exactly.
      it('covers the viewport exactly whenever the minimums allow it', () => {
        for (const n of COUNTS) {
          const tiled = tileLayout(mixed(n), template)
          if (deskRows(tiled) > GRID_VIEWPORT_ROWS) continue
          expect(deskRows(tiled)).toBe(GRID_VIEWPORT_ROWS)
          expect(area(tiled)).toBe(GRID_COLS * GRID_VIEWPORT_ROWS)
        }
      })
    })
  }

  it('reads the desk in reading order, not in creation order', () => {
    // Build a desk whose LAST window sits top-left, and tile it as focus-left.
    const [first, second] = mixed(2)
    const swapped: FinancialWindow[] = [
      { ...first!, position: { x: 8, y: 0, w: 4, h: 20 } },
      { ...second!, position: { x: 0, y: 0, w: 8, h: 20 } },
    ]
    const tiled = tileLayout(swapped, 'focus-left')

    // The window at top-left keeps the primary slot — it is the one the user
    // is looking at, and this action came from the user.
    expect(tiled.find((w) => w.id === second!.id)?.position).toEqual({ x: 0, y: 0, w: 8, h: 20 })
    // Order out is order in: the array is user-visible ordering, not geometry.
    expect(tiled.map((w) => w.id)).toEqual(swapped.map((w) => w.id))
  })

  it('lays a single window over the whole screen, whatever the template', () => {
    for (const template of LAYOUT_TEMPLATES) {
      expect(templateSlots(['chart'], template)).toEqual([{ x: 0, y: 0, w: 12, h: 20 }])
    }
  })

  it('splits columns evenly rather than by each type minimum', () => {
    // chart(min 4) · orderbook(min 2) · market-stats(min 2): a budget-style
    // split would hand these 6/3/3. As a tiling they are three columns.
    expect(templateSlots(['chart', 'orderbook', 'market-stats'], 'columns')).toEqual([
      { x: 0, y: 0, w: 4, h: 20 },
      { x: 4, y: 0, w: 4, h: 20 },
      { x: 8, y: 0, w: 4, h: 20 },
    ])
  })

  it('stacks rows the same way', () => {
    expect(templateSlots(['chart', 'positions'], 'rows')).toEqual([
      { x: 0, y: 0, w: 12, h: 10 },
      { x: 0, y: 10, w: 12, h: 10 },
    ])
  })

  it('wraps a row that cannot hold another window at its minimum width', () => {
    // Four charts at a 4-column minimum cannot share twelve columns.
    const slots = templateSlots(['chart', 'chart', 'chart', 'chart'], 'columns')
    expect(slots.filter((slot) => slot.y === 0)).toHaveLength(3)
    expect(slots[3]!.y).toBeGreaterThan(0)
  })

  it('overflows rather than clipping when the minimums cannot fit one screen', () => {
    // Twelve charts need six rows each and three per band — 24 rows.
    const tiled = tileLayout(charts(12), 'grid')
    expect(deskRows(tiled)).toBeGreaterThan(GRID_VIEWPORT_ROWS)
    expect(isOverlapFree(tiled)).toBe(true)
    for (const window of tiled) {
      expect(window.position.h).toBeGreaterThanOrEqual(MIN_WINDOW_SIZE.chart.h)
    }
  })

  it('rejects nothing and invents nothing for an empty desk', () => {
    for (const template of LAYOUT_TEMPLATES) {
      expect(tileLayout([], template)).toEqual([])
      expect(templateSlots([], template)).toEqual([])
    }
  })
})

/* ----------------------------------------------------------------- seams */

/** Windows placed by hand, so a test states the desk it means rather than
 *  inferring it from a template. */
function desk(...specs: { type: FinancialWindowType; at: WindowPosition }[]): FinancialWindow[] {
  const built = workspaceWith(...specs.map((spec) => ({ type: spec.type }))).windows
  return built.map((window, i) => ({ ...window, position: specs[i]!.at }))
}

/** The desk in the screenshot: a full-height chart, and a column of two beside it. */
function chartAndColumn(): FinancialWindow[] {
  return desk(
    { type: 'chart', at: { x: 0, y: 0, w: 8, h: 20 } },
    { type: 'trades', at: { x: 8, y: 0, w: 4, h: 10 } },
    { type: 'market-stats', at: { x: 8, y: 10, w: 4, h: 10 } },
  )
}

describe('seams — the wall between windows', () => {
  it('finds the wall a column of windows shares with its neighbour', () => {
    const windows = chartAndColumn()
    const vertical = findSeams(windows).filter((seam) => seam.axis === 'x')

    expect(vertical).toHaveLength(1)
    expect(vertical[0]).toMatchObject({ at: 8, from: 0, to: 20 })
    // Both windows on the high side move with it, not just the one you grabbed.
    expect(vertical[0]!.lowIds).toEqual([windows[0]!.id])
    expect(vertical[0]!.highIds).toEqual([windows[1]!.id, windows[2]!.id])
  })

  it('finds the wall inside the column too, spanning only the column', () => {
    const horizontal = findSeams(chartAndColumn()).filter((seam) => seam.axis === 'y')
    expect(horizontal).toHaveLength(1)
    expect(horizontal[0]).toMatchObject({ at: 10, from: 8, to: 12 })
  })

  it('moves every window on both sides, and the desk stays exactly as full', () => {
    const windows = chartAndColumn()
    const seam = findSeams(windows).find((s) => s.axis === 'x')!
    const moved = moveSeam(windows, seam, 6)

    expect(moved.map((w) => w.position)).toEqual([
      { x: 0, y: 0, w: 6, h: 20 },
      { x: 6, y: 0, w: 6, h: 10 },
      { x: 6, y: 10, w: 6, h: 10 },
    ])
    expect(isOverlapFree(moved)).toBe(true)
    expect(moved.reduce((a, w) => a + w.position.w * w.position.h, 0)).toBe(
      GRID_COLS * GRID_VIEWPORT_ROWS,
    )
  })

  // A drag that stops against a wall is what every window manager does; a
  // refusal mid-gesture would read as the desk fighting the mouse.
  it('stops at the minimum rather than refusing the drag', () => {
    const windows = chartAndColumn()
    const seam = findSeams(windows).find((s) => s.axis === 'x')!

    // The chart cannot go below 4 columns.
    expect(moveSeam(windows, seam, 0)[0]!.position.w).toBe(MIN_WINDOW_SIZE.chart.w)
    // Nor can the column below 2.
    expect(moveSeam(windows, seam, 12)[1]!.position.w).toBe(MIN_WINDOW_SIZE.trades.w)
  })

  it('reports where a wall ended up, for a drag applying one step at a time', () => {
    const windows = chartAndColumn()
    const seam = findSeams(windows).find((s) => s.axis === 'x')!
    expect(seamPosition(moveSeam(windows, seam, 6), seam)).toBe(6)
  })

  // The one case a seam must NOT exist: a window straddling the line would be
  // resized outside the wall being moved, which is how a tiling grows a hole.
  it('offers no wall where a window straddles the line', () => {
    const windows = desk(
      { type: 'chart', at: { x: 0, y: 0, w: 12, h: 12 } },
      { type: 'trades', at: { x: 0, y: 12, w: 6, h: 8 } },
      { type: 'market-stats', at: { x: 6, y: 12, w: 6, h: 8 } },
    )
    const seams = findSeams(windows)

    // The strip's own wall exists, and only under the chart that straddles it.
    expect(seams.filter((s) => s.axis === 'x')).toHaveLength(1)
    expect(seams.find((s) => s.axis === 'x')).toMatchObject({ at: 6, from: 12, to: 20 })
    // And the wall under the chart spans the full width.
    expect(seams.find((s) => s.axis === 'y')).toMatchObject({ at: 12, from: 0, to: 12 })
  })

  it('offers a wall on the outside edge of nothing', () => {
    const alone = desk({ type: 'chart', at: { x: 0, y: 0, w: 12, h: 20 } })
    expect(findSeams(alone)).toEqual([])
  })

  it('leaves every tiled desk with walls that keep it tiled', () => {
    for (const template of LAYOUT_TEMPLATES) {
      for (const n of [2, 3, 4, 5, 6]) {
        const tiled = tileLayout(mixed(n), template)
        const before = area(tiled)
        for (const seam of findSeams(tiled)) {
          const moved = moveSeam(tiled, seam, seam.at - 1)
          expect(isOverlapFree(moved)).toBe(true)
          expect(area(moved)).toBe(before)
          for (const window of moved) {
            const min = MIN_WINDOW_SIZE[window.type]
            expect(window.position.w).toBeGreaterThanOrEqual(min.w)
            expect(window.position.h).toBeGreaterThanOrEqual(min.h)
            expect(fitsGrid(window.position)).toBe(true)
          }
        }
      }
    }
  })
})

describe('splitting a slot in two', () => {
  it('gives the odd cell to the window that was already there', () => {
    const [near, far] = splitSlot({ x: 0, y: 0, w: 5, h: 10 }, 'left')!
    expect(near).toEqual({ x: 0, y: 0, w: 2, h: 10 })
    expect(far).toEqual({ x: 2, y: 0, w: 3, h: 10 })
  })

  it('puts the near half against the wall that was aimed at', () => {
    const slot: WindowPosition = { x: 4, y: 2, w: 4, h: 8 }
    expect(splitSlot(slot, 'right')![0]).toEqual({ x: 6, y: 2, w: 2, h: 8 })
    expect(splitSlot(slot, 'top')![0]).toEqual({ x: 4, y: 2, w: 4, h: 4 })
    expect(splitSlot(slot, 'bottom')![0]).toEqual({ x: 4, y: 6, w: 4, h: 4 })
  })

  it('covers the whole of the slot it cut and no more, whichever wall', () => {
    for (const side of ['left', 'right', 'top', 'bottom'] as const) {
      for (const slot of [
        { x: 0, y: 0, w: 12, h: 20 },
        { x: 3, y: 5, w: 7, h: 3 },
        { x: 9, y: 1, w: 2, h: 2 },
      ]) {
        const halves = splitSlot(slot, side)!
        const [near, far] = halves
        expect(near.w * near.h + far.w * far.h).toBe(slot.w * slot.h)
        expect(isOverlapFree(asWindows(halves))).toBe(true)
      }
    }
  })

  it('refuses a slot one cell thick across the wall being split', () => {
    expect(splitSlot({ x: 0, y: 0, w: 1, h: 10 }, 'left')).toBeNull()
    expect(splitSlot({ x: 0, y: 0, w: 10, h: 1 }, 'top')).toBeNull()
    // The other axis is still fair game — one cell wide is not one cell tall.
    expect(splitSlot({ x: 0, y: 0, w: 1, h: 10 }, 'top')).not.toBeNull()
  })
})

describe('where a dropped window settles', () => {
  const windows = chartAndColumn()

  it('falls until it lands on something, not where it was let go', () => {
    // Column 8 is occupied down to row 20, so a 4-wide slot dropped at row 14
    // beside it stays at row 14 only if something is under it — here nothing
    // is, and it falls to the top.
    const away = desk({ type: 'chart', at: { x: 0, y: 0, w: 6, h: 10 } })
    expect(settlePosition(away, { x: 6, y: 14, w: 4, h: 6 })).toEqual({
      x: 6,
      y: 0,
      w: 4,
      h: 6,
    })
  })

  it('lands on the floor of the window above it', () => {
    const withHole = desk(
      { type: 'chart', at: { x: 0, y: 0, w: 6, h: 20 } },
      { type: 'trades', at: { x: 6, y: 0, w: 6, h: 10 } },
    )
    expect(settlePosition(withHole, { x: 6, y: 16, w: 3, h: 10 })).toEqual({
      x: 6,
      y: 10,
      w: 3,
      h: 10,
    })
  })

  it('refuses cells somebody else is standing on, or none at all', () => {
    expect(settlePosition(windows, { x: 8, y: 0, w: 4, h: 10 })).toBeNull()
    expect(settlePosition(windows, { x: 10, y: 0, w: 4, h: 10 })).toBeNull()
    // Unless the one standing there is the window being carried.
    expect(settlePosition(windows, { x: 8, y: 0, w: 4, h: 10 }, windows[1]!.id)).toEqual({
      x: 8,
      y: 0,
      w: 4,
      h: 10,
    })
  })
})

function asWindows(slots: readonly WindowPosition[]): FinancialWindow[] {
  return desk(...slots.map((at) => ({ type: 'market-stats' as FinancialWindowType, at })))
}
