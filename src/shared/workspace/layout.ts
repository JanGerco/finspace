// Deterministic layout.
//
// The model must not compute geometry. It expresses intent
// — "primary is the BTC chart" — and everything below turns that into {x,y,w,h}
// on a 12-column grid. No randomness, no clock, no LLM: same input, same desk.
//
// The invariants every exported function upholds:
//   * no two windows overlap,
//   * every window is at least its type's minimum size,
//   * every window fits inside the 12 columns,
//   * layout is vertically compacted, matching react-grid-layout's default so
//     the grid does not shuffle things the instant it mounts,
//   * the desk fits in GRID_VIEWPORT_ROWS whenever the windows' own minimum
//     heights allow it — see `gridSlots`.

import { GRID_COLS, GRID_VIEWPORT_ROWS } from './schemas'
import type { FinancialWindow, FinancialWindowType, WindowPosition } from './types'
import { MIN_WINDOW_SIZE } from './types'

export { GRID_COLS, GRID_VIEWPORT_ROWS }

/** What the agent is allowed to say about layout: which window matters most,
 *  and the order of the rest. Never coordinates. */
export interface LayoutHint {
  /** Window that should occupy the primary slot of the chosen pattern. */
  primaryWindowId?: string
  /** Remaining ids in descending importance. Ids not listed keep their relative
   *  order behind the ones that are. Unknown ids are ignored, not an error —
   *  a stale id from the model should not cost the user their layout. */
  importance?: readonly string[]
}

/* ------------------------------------------------------------- rectangles */

function overlaps(a: WindowPosition, b: WindowPosition): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** True when no two windows share a cell. The property tests assert this after
 *  every layout operation; it is the grid's first invariant. */
export function isOverlapFree(windows: readonly FinancialWindow[]): boolean {
  for (let i = 0; i < windows.length; i++) {
    for (let j = i + 1; j < windows.length; j++) {
      if (overlaps(windows[i]!.position, windows[j]!.position)) return false
    }
  }
  return true
}

export function fitsGrid(position: WindowPosition): boolean {
  return position.x >= 0 && position.w >= 1 && position.x + position.w <= GRID_COLS
}

/** Clamp w/h up to the type minimum, and pull x left if the result would spill
 *  past column 12. Growing a window must never push it off the grid. */
export function enforceMinimumSize(
  type: FinancialWindowType,
  position: WindowPosition,
): WindowPosition {
  const min = MIN_WINDOW_SIZE[type]
  const w = Math.min(GRID_COLS, Math.max(position.w, min.w))
  const h = Math.max(position.h, min.h)
  const x = Math.min(position.x, GRID_COLS - w)
  return { x: Math.max(0, x), y: position.y, w, h }
}

/* ------------------------------------------------------ overlap resolution */

/**
 * Push overlapping windows downward, then compact upward — the same two moves
 * react-grid-layout makes, so our result and the grid's agree and a window does
 * not visibly jump after the agent places it.
 *
 * `priorityId` wins ties: when the user drags A onto B, A keeps the cell it was
 * dropped in and B is the one that moves. Without it the window that happened to
 * sort first would win, which reads as the drag being rejected.
 */
export function resolveOverlaps(
  windows: readonly FinancialWindow[],
  priorityId?: string,
): FinancialWindow[] {
  const ordered = orderForPacking(windows, priorityId)

  const placed: FinancialWindow[] = []
  for (const window of ordered) {
    let y = window.position.y
    while (placed.some((p) => overlaps({ ...window.position, y }, p.position))) y++
    placed.push({ ...window, position: { ...window.position, y } })
  }

  return restoreOrder(windows, compactUpward(placed, priorityId))
}

function orderForPacking(
  windows: readonly FinancialWindow[],
  priorityId?: string,
): FinancialWindow[] {
  const rest = windows
    .filter((w) => w.id !== priorityId)
    .slice()
    .sort(byRowThenColumn)
  const priority = windows.find((w) => w.id === priorityId)
  return priority ? [priority, ...rest] : rest
}

function byRowThenColumn(a: FinancialWindow, b: FinancialWindow): number {
  if (a.position.y !== b.position.y) return a.position.y - b.position.y
  return a.position.x - b.position.x
}

/** Float every window as far up as it will go without colliding. */
function compactUpward(windows: readonly FinancialWindow[], priorityId?: string): FinancialWindow[] {
  const ordered = orderForPacking(windows, priorityId).slice().sort(byRowThenColumn)
  const settled: FinancialWindow[] = []
  for (const window of ordered) {
    let y = window.position.y
    while (y > 0 && !settled.some((s) => overlaps({ ...window.position, y: y - 1 }, s.position))) {
      y--
    }
    settled.push({ ...window, position: { ...window.position, y } })
  }
  return settled
}

/** Packing reorders; the windows array is user-visible order (tab order, z-order
 *  hints, "the third window"). Put it back the way it came in. */
function restoreOrder(
  original: readonly FinancialWindow[],
  packed: readonly FinancialWindow[],
): FinancialWindow[] {
  const byId = new Map(packed.map((w) => [w.id, w]))
  return original.map((w) => byId.get(w.id) ?? w)
}

/* ------------------------------------------------------------- find a slot */

/**
 * Place ONE new window without disturbing the ones already there — what
 * `create_window` uses when the caller does not supply a position.
 *
 * Scans top-to-bottom, left-to-right for the first free rectangle, so windows
 * fill gaps before the desk grows downward. If nothing fits inside the current
 * extent, it lands in a fresh row below everything.
 */
export function findSlot(
  windows: readonly FinancialWindow[],
  size: { w: number; h: number },
): WindowPosition {
  const w = Math.min(GRID_COLS, Math.max(1, Math.floor(size.w)))
  const h = Math.max(1, Math.floor(size.h))
  const bottom = windows.reduce((max, win) => Math.max(max, win.position.y + win.position.h), 0)

  for (let y = 0; y <= bottom; y++) {
    for (let x = 0; x + w <= GRID_COLS; x++) {
      const candidate = { x, y, w, h }
      if (!windows.some((win) => overlaps(candidate, win.position))) return candidate
    }
  }
  return { x: 0, y: bottom, w, h }
}

/* ---------------------------------------------------------------- patterns */

/**
 * Rebuild the whole desk from scratch (the standard patterns), honouring a hint about
 * what matters. This is what the agent reaches for after adding or removing
 * several windows — "recompute the layout sensibly".
 *
 *   1  full
 *   2  70 / 30
 *   3  large primary + two stacked secondary
 *   4  primary + right sidebar + bottom strip
 *   5+ primary + sidebar + a strip of up to three per row
 *
 * Slot geometry is fixed per pattern; the hint only decides WHICH window gets
 * WHICH slot. That separation is the whole point — the model reorders, the code
 * measures.
 */
export function generateLayout(
  windows: readonly FinancialWindow[],
  hint: LayoutHint = {},
): FinancialWindow[] {
  if (windows.length === 0) return []

  const ordered = orderByImportance(windows, hint)
  // Types, not just a count: how short a row is allowed to be depends on what
  // is standing in it, and that is what makes the desk fit a screen.
  const slots = slotsFor(ordered.map((w) => w.type))

  const laid = ordered.map((window, i) =>
    withPosition(window, enforceMinimumSize(window.type, slots[i] ?? slots[slots.length - 1]!)),
  )

  return restoreOrder(windows, resolveOverlaps(laid))
}

function withPosition(window: FinancialWindow, position: WindowPosition): FinancialWindow {
  return { ...window, position }
}

/** Primary first, then anything the hint ranked, then the rest in place. */
function orderByImportance(
  windows: readonly FinancialWindow[],
  hint: LayoutHint,
): FinancialWindow[] {
  const rank = new Map<string, number>()
  if (hint.primaryWindowId !== undefined) rank.set(hint.primaryWindowId, -1)
  hint.importance?.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i)
  })

  return windows
    .map((window, index) => ({ window, index }))
    .sort((a, b) => {
      const ra = rank.get(a.window.id)
      const rb = rank.get(b.window.id)
      if (ra !== undefined && rb !== undefined) return ra - rb
      if (ra !== undefined) return -1
      if (rb !== undefined) return 1
      return a.index - b.index
    })
    .map((entry) => entry.window)
}

const FULL = GRID_VIEWPORT_ROWS

/**
 * Ceiling on the primary band for 5+ desks.
 *
 * The primary/sidebar reading is the point of the pattern, so the band takes
 * every row the strips below it do not need — but capped, because a 15-row
 * primary over a single 5-row strip stops looking like a desk and starts
 * looking like one window with a footnote.
 */
const TOP_BAND_CAP = 12

/** Windows per strip row. Three 4-column slots is the narrowest split every
 *  window type still fits — the widest minimum width is 4 (chart, positions). */
const PER_ROW = 3

function minHeight(type: FinancialWindowType): number {
  return MIN_WINDOW_SIZE[type].h
}

function sum(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0)
}

function slotsFor(types: readonly FinancialWindowType[]): WindowPosition[] {
  const count = types.length
  switch (count) {
    case 1:
      return [{ x: 0, y: 0, w: GRID_COLS, h: FULL }]
    case 2:
      // 8/4 of twelve columns — the closest 12-grid expression of 70/30.
      return [
        { x: 0, y: 0, w: 8, h: FULL },
        { x: 8, y: 0, w: 4, h: FULL },
      ]
    case 3:
      return [
        { x: 0, y: 0, w: 8, h: FULL },
        { x: 8, y: 0, w: 4, h: FULL / 2 },
        { x: 8, y: FULL / 2, w: 4, h: FULL / 2 },
      ]
    case 4:
      return [
        { x: 0, y: 0, w: 8, h: 14 },
        { x: 8, y: 0, w: 4, h: 14 },
        { x: 0, y: 14, w: 6, h: 6 },
        { x: 6, y: 14, w: 6, h: 6 },
      ]
    default:
      return gridSlots(types)
  }
}

/**
 * 5+: the primary/sidebar band, then the remainder in equal-width rows of at
 * most three so nothing gets slivered.
 *
 * Heights are a BUDGET, not a constant. The old version gave the band 12 rows
 * and every strip 8, which is a fixed 12 + 8n — so six windows produced a
 * 28-row desk and nine produced 36, against a 20-row viewport. `.grid-host`
 * scrolls, so nothing was clipped and nothing looked broken; the desk was
 * simply mostly not on screen, which is a worse failure than a visible one
 * because nobody notices it.
 *
 * Now the strips are costed first, at the tallest MINIMUM height standing in
 * each row, and the band takes what is left. That ordering is deliberate: the
 * strips are the part that cannot shrink, so they get their floor and the
 * primary — the one window with room to give — absorbs the variance.
 *
 * When even the minimums do not fit, the desk overflows and scrolls rather
 * than clipping or refusing. That is a real state (twelve charts cannot share
 * one screen at a 6-row minimum) and `deskRows` reports it honestly instead of
 * pretending otherwise.
 */
function gridSlots(types: readonly FinancialWindowType[]): WindowPosition[] {
  const rows = chunk(types.slice(2), PER_ROW)
  const rowMinimums = rows.map((row) => Math.max(...row.map(minHeight)))
  const bandMinimum = Math.max(minHeight(types[0]!), minHeight(types[1]!))

  const bandHeight = clamp(FULL - sum(rowMinimums), bandMinimum, TOP_BAND_CAP)
  const rowHeights = distribute(FULL - bandHeight, rowMinimums)

  const slots: WindowPosition[] = [
    { x: 0, y: 0, w: 8, h: bandHeight },
    { x: 8, y: 0, w: 4, h: bandHeight },
  ]

  let y = bandHeight
  rows.forEach((row, index) => {
    const h = rowHeights[index]!
    const width = Math.floor(GRID_COLS / row.length)
    row.forEach((_type, col) => {
      // Last window in the row absorbs the remainder so the row is exactly 12 wide.
      const isLast = col === row.length - 1
      slots.push({
        x: col * width,
        y,
        w: isLast ? GRID_COLS - col * width : width,
        h,
      })
    })
    y += h
  })

  return slots
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), Math.max(low, high))
}

/**
 * Hand each row its minimum, then spread whatever is left over round-robin from
 * the top.
 *
 * Round-robin rather than all-to-the-first: a spare row given entirely to one
 * strip makes it visibly taller than its neighbours for no reason a user could
 * name. Spreading keeps rows within one row of each other.
 *
 * A budget smaller than the minimums returns the minimums unchanged — the desk
 * then exceeds the viewport, which is the honest outcome and never a clipped
 * or sub-minimum window.
 */
function distribute(budget: number, minimums: readonly number[]): number[] {
  const heights = minimums.slice()
  if (heights.length === 0) return heights

  let slack = budget - sum(minimums)
  for (let i = 0; slack > 0; i = (i + 1) % heights.length) {
    heights[i]! += 1
    slack -= 1
  }
  return heights
}

/* --------------------------------------------------------------- templates */

/**
 * The named ways a desk can be tiled — what the layout picker offers, and the
 * manual counterpart to the automatic patterns above.
 *
 * Every template TILES: the slots it returns cover the twelve columns exactly,
 * with no gap and no overlap, and cover the viewport's rows exactly whenever
 * the windows' own minimum heights allow it. That is the difference between
 * these and `findSlot`, which places one window into whatever hole it can see
 * and leaves the rest of the screen as it found it.
 *
 * `auto` is the patterns in `slotsFor` — full, 70/30, primary + stack, and so
 * on. It is the best answer for most desks; the other five exist because
 * "best" is a judgement the person looking at the screen is allowed to make.
 */
export const LAYOUT_TEMPLATES = [
  'auto',
  'grid',
  'columns',
  'rows',
  'focus-left',
  'focus-top',
] as const

export type LayoutTemplate = (typeof LAYOUT_TEMPLATES)[number]

export const LAYOUT_TEMPLATE_LABELS: Record<LayoutTemplate, string> = {
  auto: 'Auto',
  grid: 'Grid',
  columns: 'Columns',
  rows: 'Rows',
  'focus-left': 'Focus left',
  'focus-top': 'Focus top',
}

export function isLayoutTemplate(value: unknown): value is LayoutTemplate {
  return typeof value === 'string' && (LAYOUT_TEMPLATES as readonly string[]).includes(value)
}

/** Share of the viewport a focused window takes before the strip below it is
 *  costed. Capped rather than fixed for the same reason `TOP_BAND_CAP` is. */
const FOCUS_BAND_CAP = 13

/** Columns the focused window takes in `focus-left` — 8/4, the 12-grid's
 *  expression of 70/30, and the same split the two-window pattern uses. */
const FOCUS_COLS = 8

/**
 * Slot geometry for one template and one list of window types.
 *
 * Types, not a count: how narrow a slot may be depends on what stands in it,
 * and respecting that here is what keeps the grid from correcting our layout
 * the moment it mounts — react-grid-layout enforces the same minimums.
 */
export function templateSlots(
  types: readonly FinancialWindowType[],
  template: LayoutTemplate,
): WindowPosition[] {
  if (types.length === 0) return []

  const viewport = { x: 0, y: 0, w: GRID_COLS, h: FULL }
  const rest = types.slice(1)

  switch (template) {
    case 'auto':
      return slotsFor(types)
    case 'rows':
      return fillRect(types, viewport, 1)
    case 'columns':
      return fillRect(types, viewport, types.length)
    case 'grid':
      return fillRect(types, viewport, Math.ceil(Math.sqrt(types.length)))
    case 'focus-left': {
      if (rest.length === 0) return [viewport]
      return [
        { x: 0, y: 0, w: FOCUS_COLS, h: FULL },
        ...fillRect(
          rest,
          { x: FOCUS_COLS, y: 0, w: GRID_COLS - FOCUS_COLS, h: FULL },
          rest.length,
        ),
      ]
    }
    case 'focus-top': {
      if (rest.length === 0) return [viewport]
      // The strip is costed first and the focused window absorbs the variance —
      // the same ordering `gridSlots` uses, and for the same reason: the strip
      // is the part that cannot shrink.
      const stripRows = packRows(rest, GRID_COLS, rest.length)
      const stripNeed = sum(stripRows.map((row) => Math.max(...row.map(minHeight))))
      const bandHeight = clamp(FULL - stripNeed, minHeight(types[0]!), FOCUS_BAND_CAP)
      return [
        { x: 0, y: 0, w: GRID_COLS, h: bandHeight },
        ...fillRect(rest, { x: 0, y: bandHeight, w: GRID_COLS, h: FULL - bandHeight }, rest.length),
      ]
    }
  }
}

/**
 * Tile the desk into a template, in READING ORDER.
 *
 * Reading order rather than creation order because this is a manual action:
 * the desk you are looking at is the one you asked to tidy, so the window at
 * top-left stays the one that gets the primary slot. `generateLayout` keeps
 * creation order and its hint — that path belongs to the agent, which states
 * importance rather than pointing at a corner of the screen.
 */
export function tileLayout(
  windows: readonly FinancialWindow[],
  template: LayoutTemplate,
): FinancialWindow[] {
  if (windows.length === 0) return []

  const ordered = windows.slice().sort(byRowThenColumn)
  const slots = templateSlots(
    ordered.map((w) => w.type),
    template,
  )
  const laid = ordered.map((window, i) =>
    withPosition(window, slots[i] ?? slots[slots.length - 1]!),
  )
  return restoreOrder(windows, laid)
}

/**
 * Fill a rectangle with `types`, in bands of at most `perRow`.
 *
 * Bands are packed by MINIMUM width, so a row holds as many windows as can
 * actually stand in it and no more — three is the usual answer on twelve
 * columns, but four order books (minimum 2 each) genuinely fit. Widths and
 * heights are then spread as evenly as those minimums allow, which is what
 * makes the result read as a tiling rather than as a pile.
 *
 * The one case it cannot satisfy is a desk whose minimum heights exceed the
 * viewport — twelve charts at six rows each. Then every band takes its floor,
 * the desk runs past the fold and `.grid-host` scrolls. That is the honest
 * outcome; a clipped window or a sub-minimum one is not.
 */
function fillRect(
  types: readonly FinancialWindowType[],
  rect: WindowPosition,
  perRow: number,
): WindowPosition[] {
  const rows = packRows(types, rect.w, perRow)
  const heights = spread(
    rect.h,
    rows.map((row) => Math.max(...row.map(minHeight))),
  )

  const slots: WindowPosition[] = []
  let y = rect.y
  rows.forEach((row, index) => {
    const h = heights[index]!
    const widths = spread(rect.w, row.map(minWidth))
    let x = rect.x
    row.forEach((_type, column) => {
      // Clamped for safety, never in practice: `packRows` only puts windows in
      // a band whose minimums fit it. A slot that spilled past column 12 would
      // fail `fitsGrid` and be corrected by the grid behind our back.
      const w = Math.max(1, Math.min(widths[column]!, GRID_COLS - x))
      slots.push({ x, y, w, h })
      x += w
    })
    y += h
  })
  return slots
}

/** Greedy: as many windows per band as fit by minimum width, never more than
 *  `perRow`, never fewer than one. */
function packRows(
  types: readonly FinancialWindowType[],
  width: number,
  perRow: number,
): FinancialWindowType[][] {
  const cap = Math.max(1, Math.floor(perRow))
  const rows: FinancialWindowType[][] = []
  let row: FinancialWindowType[] = []
  let used = 0

  for (const type of types) {
    const need = Math.min(minWidth(type), width)
    if (row.length > 0 && (row.length >= cap || used + need > width)) {
      rows.push(row)
      row = []
      used = 0
    }
    row.push(type)
    used += need
  }
  if (row.length > 0) rows.push(row)
  return rows
}

/**
 * Split `total` as evenly as the minimums allow.
 *
 * Even first, then raise anything under its floor by taking from whichever
 * neighbour has the most to spare. Even-first is the difference between a row
 * that reads as columns and one that reads as a chart with two offcuts: giving
 * each window its minimum and spreading the remainder round-robin (what
 * `distribute` does for the automatic patterns) weights every slot by its own
 * floor, which is right for a budgeted band and wrong for a tiling.
 *
 * Returns the minimums unchanged when they do not fit — the caller's rectangle
 * then overflows, which is stated rather than hidden.
 */
function spread(total: number, minimums: readonly number[]): number[] {
  const count = minimums.length
  if (count === 0) return []

  const base = Math.floor(total / count)
  const remainder = total - base * count
  const sizes = minimums.map((_min, i) => base + (i < remainder ? 1 : 0))

  for (let i = 0; i < count; i++) {
    while (sizes[i]! < minimums[i]!) {
      const donor = mostSpare(sizes, minimums, i)
      if (donor === -1) return minimums.slice()
      sizes[donor]! -= 1
      sizes[i]! += 1
    }
  }
  return sizes
}

/** The index with the most room above its own minimum, or -1 if nobody can give. */
function mostSpare(sizes: readonly number[], minimums: readonly number[], skip: number): number {
  let best = -1
  let bestSpare = 0
  sizes.forEach((size, i) => {
    if (i === skip) return
    const spare = size - minimums[i]!
    if (spare > bestSpare) {
      best = i
      bestSpare = spare
    }
  })
  return best
}

function minWidth(type: FinancialWindowType): number {
  return MIN_WINDOW_SIZE[type].w
}

/** True when a window of this type can stand in this slot without being
 *  smaller than it can render. What `enforceMinimumSize` would have to change. */
export function meetsMinimumSize(type: FinancialWindowType, position: WindowPosition): boolean {
  const min = MIN_WINDOW_SIZE[type]
  return position.w >= min.w && position.h >= min.h
}

/* ---------------------------------------------------------- split & settle */

/** The wall of a slot a dropped window arrives against. */
export type SplitSide = 'left' | 'right' | 'top' | 'bottom'

/**
 * Cut one slot in two along the wall named by `side`.
 *
 * This is what "put it BETWEEN those two" costs: the room has to come from
 * somewhere, and taking it from the one window being dropped on is the only
 * answer that touches nothing else on the desk. `near` is the half against
 * `side` — where the arriving window lands — and `far` is what the window
 * being split keeps.
 *
 * The odd column goes to `far`, the window that was already there. Losing
 * exactly half is the worst case for whoever is being cut, and it is the one
 * that must not surprise them.
 *
 * `null` when the slot is one cell thick along that axis: there is no wall to
 * put anything against, and half of one is not a slot.
 */
export function splitSlot(
  position: WindowPosition,
  side: SplitSide,
): [near: WindowPosition, far: WindowPosition] | null {
  if (side === 'left' || side === 'right') {
    if (position.w < 2) return null
    const nearW = Math.floor(position.w / 2)
    const farW = position.w - nearW
    return side === 'left'
      ? [
          { ...position, w: nearW },
          { ...position, x: position.x + nearW, w: farW },
        ]
      : [
          { ...position, x: position.x + farW, w: nearW },
          { ...position, w: farW },
        ]
  }

  if (position.h < 2) return null
  const nearH = Math.floor(position.h / 2)
  const farH = position.h - nearH
  return side === 'top'
    ? [
        { ...position, h: nearH },
        { ...position, y: position.y + nearH, h: farH },
      ]
    : [
        { ...position, y: position.y + farH, h: nearH },
        { ...position, h: farH },
      ]
}

/**
 * Where a window dropped on empty cells actually comes to rest.
 *
 * Not where it was released: the desk is vertically compacted, so a window let
 * go over a gap with nothing under it falls until it lands on something. This
 * says where that is, so the outline drawn under the cursor and the position
 * finally committed are computed by the same rule instead of agreeing by
 * accident.
 *
 * `null` means the drop is not on offer at all — off the grid, or overlapping
 * a window that is staying put. `ignoreId` is the window being carried: it is
 * leaving the slot it currently sits in, so it cannot block itself.
 */
export function settlePosition(
  windows: readonly FinancialWindow[],
  position: WindowPosition,
  ignoreId?: string,
): WindowPosition | null {
  if (!fitsGrid(position) || position.y < 0 || position.h < 1) return null

  const others = windows.filter((w) => w.id !== ignoreId)
  if (others.some((w) => overlaps(position, w.position))) return null

  let y = position.y
  while (y > 0 && !others.some((w) => overlaps({ ...position, y: y - 1 }, w.position))) y--
  return { ...position, y }
}

/* ------------------------------------------------------------------ seams */

/**
 * A wall between windows, and the one gesture that keeps a tiling a tiling.
 *
 * Dragging a window's own edge grows that window and leaves a hole beside it.
 * Dragging a SEAM moves the boundary: everything on the low side grows by the
 * same amount everything on the high side gives up, so the desk stays exactly
 * as full as it was. That is what a snap layout does, and it is why the
 * individual resize now lives on the corners only.
 *
 * A seam is not simply an x coordinate. It is a coordinate over a SEGMENT —
 * in a focus-top desk the wall between the two strip windows exists only
 * below the primary, and moving it must not touch anything above.
 */
export interface Seam {
  /** `x` is a wall between columns; `y` is a wall between rows. */
  axis: 'x' | 'y'
  /** The grid line it stands on: the low side ends here, the high side starts here. */
  at: number
  /** The span it covers along the other axis — `from` inclusive, `to` exclusive. */
  from: number
  to: number
  /** How far `at` can travel before something hits its own minimum size. */
  min: number
  max: number
  /** Windows that grow when the wall moves up-axis, and those that give way. */
  lowIds: string[]
  highIds: string[]
}

interface Range {
  lo: number
  hi: number
}

/**
 * Every wall the user is allowed to drag.
 *
 * A candidate coordinate becomes a seam only where the two sides genuinely
 * meet: somebody ends there, somebody starts there, and no third window
 * straddles the line in that segment. Anywhere that does not hold, there is no
 * handle at all and the corner grip is the only way to resize — a wall that
 * moved half a window would be worse than no wall.
 */
export function findSeams(windows: readonly FinancialWindow[]): Seam[] {
  return [...seamsOnAxis(windows, 'x'), ...seamsOnAxis(windows, 'y')]
}

/**
 * Move a wall to `target`, clamped to what the minimum sizes allow.
 *
 * Clamped rather than refused: a drag that stops against a wall is what every
 * window manager does, and a rejection mid-gesture would read as the desk
 * fighting the mouse.
 */
export function moveSeam(
  windows: readonly FinancialWindow[],
  seam: Seam,
  target: number,
): FinancialWindow[] {
  const to = clamp(Math.round(target), seam.min, seam.max)
  const delta = to - seam.at
  if (delta === 0) return windows.slice()

  const low = new Set(seam.lowIds)
  const high = new Set(seam.highIds)

  return windows.map((window) => {
    if (low.has(window.id)) return resizedBy(window, seam.axis, delta)
    if (high.has(window.id)) return shiftedBy(window, seam.axis, delta)
    return window
  })
}

/** Where a seam actually ended up, read off the window that anchors it. Used by
 *  a live drag, which has to ask again after every step it applied. */
export function seamPosition(
  windows: readonly FinancialWindow[],
  seam: Pick<Seam, 'axis' | 'lowIds'>,
): number | null {
  const anchor = windows.find((w) => w.id === seam.lowIds[0])
  if (!anchor) return null
  return across(anchor, seam.axis).hi
}

function seamsOnAxis(windows: readonly FinancialWindow[], axis: Seam['axis']): Seam[] {
  const seams: Seam[] = []
  const coordinates = [...new Set(windows.map((w) => across(w, axis).hi))].sort((a, b) => a - b)

  for (const at of coordinates) {
    const enders = windows.filter((w) => across(w, axis).hi === at)
    const starters = windows.filter((w) => across(w, axis).lo === at)
    if (enders.length === 0 || starters.length === 0) continue
    const crossers = windows.filter((w) => across(w, axis).lo < at && across(w, axis).hi > at)

    for (const run of meetingRuns(enders, starters, crossers, axis)) {
      // Participants must live entirely inside the run. One that straddles its
      // end would be resized outside the wall being moved, which is how a
      // tiling grows an overlap.
      const touching = (list: readonly FinancialWindow[]): FinancialWindow[] =>
        list.filter((w) => overlapping(along(w, axis), run))
      const lows = touching(enders)
      const highs = touching(starters)
      if (lows.length === 0 || highs.length === 0) continue
      if (![...lows, ...highs].every((w) => inside(along(w, axis), run))) continue

      seams.push({
        axis,
        at,
        from: run.lo,
        to: run.hi,
        min: Math.max(...lows.map((w) => across(w, axis).lo + minimum(w, axis))),
        max: Math.min(...highs.map((w) => across(w, axis).hi - minimum(w, axis))),
        lowIds: lows.map((w) => w.id),
        highIds: highs.map((w) => w.id),
      })
    }
  }
  return seams
}

/**
 * The stretches along the wall where both sides are present and nothing
 * straddles it, merged into maximal runs.
 *
 * Walks the elementary intervals cut by every participant's edges, which is
 * what lets one desk hold a full-height wall and another hold one that exists
 * only under the primary window.
 */
function meetingRuns(
  enders: readonly FinancialWindow[],
  starters: readonly FinancialWindow[],
  crossers: readonly FinancialWindow[],
  axis: Seam['axis'],
): Range[] {
  const marks = new Set<number>()
  for (const window of [...enders, ...starters, ...crossers]) {
    const range = along(window, axis)
    marks.add(range.lo)
    marks.add(range.hi)
  }

  const points = [...marks].sort((a, b) => a - b)
  const runs: Range[] = []

  for (let i = 0; i < points.length - 1; i++) {
    const cell: Range = { lo: points[i]!, hi: points[i + 1]! }
    const met =
      enders.some((w) => covers(along(w, axis), cell)) &&
      starters.some((w) => covers(along(w, axis), cell)) &&
      !crossers.some((w) => covers(along(w, axis), cell))
    if (!met) continue

    const last = runs[runs.length - 1]
    if (last && last.hi === cell.lo) last.hi = cell.hi
    else runs.push({ ...cell })
  }
  return runs
}

/** The window's extent ACROSS the wall — the axis the seam moves along. */
function across(window: FinancialWindow, axis: Seam['axis']): Range {
  const { x, y, w, h } = window.position
  return axis === 'x' ? { lo: x, hi: x + w } : { lo: y, hi: y + h }
}

/** The window's extent ALONG the wall — the axis the seam spans. */
function along(window: FinancialWindow, axis: Seam['axis']): Range {
  const { x, y, w, h } = window.position
  return axis === 'x' ? { lo: y, hi: y + h } : { lo: x, hi: x + w }
}

function minimum(window: FinancialWindow, axis: Seam['axis']): number {
  const min = MIN_WINDOW_SIZE[window.type]
  return axis === 'x' ? min.w : min.h
}

function covers(range: Range, cell: Range): boolean {
  return range.lo <= cell.lo && range.hi >= cell.hi
}

function inside(range: Range, run: Range): boolean {
  return range.lo >= run.lo && range.hi <= run.hi
}

function overlapping(range: Range, run: Range): boolean {
  return range.lo < run.hi && run.lo < range.hi
}

function resizedBy(window: FinancialWindow, axis: Seam['axis'], delta: number): FinancialWindow {
  const { position } = window
  return {
    ...window,
    position:
      axis === 'x'
        ? { ...position, w: position.w + delta }
        : { ...position, h: position.h + delta },
  }
}

function shiftedBy(window: FinancialWindow, axis: Seam['axis'], delta: number): FinancialWindow {
  const { position } = window
  return {
    ...window,
    position:
      axis === 'x'
        ? { ...position, x: position.x + delta, w: position.w - delta }
        : { ...position, y: position.y + delta, h: position.h - delta },
  }
}

/* ------------------------------------------------------------- measurement */

/**
 * Rows the desk occupies, top to bottom.
 *
 * Compare with `GRID_VIEWPORT_ROWS` to know whether it fits on one screen.
 * Exported because "does this fit" is a question the reducer answers in a tool
 * result and the e2e harness asserts on — and neither should be re-deriving it
 * from window positions by hand.
 */
export function deskRows(windows: readonly FinancialWindow[]): number {
  return windows.reduce((max, w) => Math.max(max, w.position.y + w.position.h), 0)
}
