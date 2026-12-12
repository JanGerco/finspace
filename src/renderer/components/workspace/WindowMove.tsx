// Moving a window — pick it up by the header, drop it somewhere that
// means something.
//
// A drop has three outcomes, and which one you get is decided by WHERE inside
// the desk the pointer is when you let go:
//
//   * the MIDDLE of another window   → the two change places
//   * an EDGE of another window      → that window is cut in half and the
//                                      carried one takes the half you aimed at
//   * FREE CELLS                     → it moves there
//
// Anywhere else — a half the carried window does not fit in, a pair that
// cannot trade slots, the rail — is the fourth outcome, which is nothing at
// all, and every one of them is drawn before it happens. Swapping alone could
// reorder a desk but never regroup one: with every seat taken there was no way
// to say "this belongs next to that", which is what the edge bands are for.
//
// react-grid-layout's own dragging is switched OFF for this (`dragConfig.
// enabled`). It cannot express the gesture: RGL moves an item and shoves the
// others out of the way as you drag, and it has no way to say "put that back" —
// once its internal layout has moved, only a genuinely different `layout` prop
// resets it. So the window under the cursor here is a GHOST, the real one stays
// in its slot until the drop lands, and nothing needs undoing when it does not.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX, PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { meetsMinimumSize, settlePosition, splitSlot } from '@shared/workspace'
import type { FinancialWindow, SplitSide, WindowPosition } from '@shared/workspace'
import {
  cellUnder,
  centreOf,
  contains,
  gridGeometry,
  halfOf,
  inflate,
  nearestSide,
  rectOf,
} from '@/lib/grid-geometry'
import type { GridGeometry, Rect } from '@/lib/grid-geometry'
import { useWorkspaceStore } from '@/stores/workspaceStore'

/** What releasing here would do. Never a guess: everything needed to commit the
 *  move is decided while the pointer is still down, so the region drawn under
 *  the cursor and the mutation that follows cannot disagree. */
type Drop =
  | { kind: 'swap'; zone: Rect; targetId: string }
  | { kind: 'insert'; zone: Rect; targetId: string; side: SplitSide }
  | { kind: 'place'; zone: Rect; at: WindowPosition }

interface MoveState {
  /** The window being carried. It stays in its slot, dimmed. */
  windowId: string
  /** The outline under the cursor. */
  ghost: Rect
  /** Where it would land, if released now. */
  drop: Drop | null
}

export interface WindowMove {
  movingId: string | null
  /** The window a drop would act on — trade places with, or cut in half. */
  targetId: string | null
  state: MoveState | null
  start: (windowId: string, event: ReactPointerEvent<HTMLElement>) => void
}

interface Params {
  hostRef: RefObject<HTMLDivElement | null>
  width: number
  rowHeight: number
  margin: [number, number]
}

/**
 * Where the carried window would go, given the pointer and the outline it is
 * dragging behind it.
 *
 * The window under the POINTER decides, not the one the ghost overlaps: a
 * window-sized outline touches three neighbours at once, and the cursor is the
 * thing the user is actually aiming. Windows are hit-tested a gutter wide, so
 * the gap between two of them belongs to the nearer one — the wall between A
 * and B is exactly what someone dropping between them is pointing at.
 */
function dropAt(
  point: { x: number; y: number },
  ghost: Rect,
  source: FinancialWindow,
  windows: readonly FinancialWindow[],
  geometry: GridGeometry,
): Drop | null {
  for (const candidate of windows) {
    if (candidate.id === source.id) continue
    const rect = rectOf(candidate.position, geometry)
    if (!contains(inflate(rect, geometry), point.x, point.y)) continue

    // The middle: a swap. Each window has to fit the OTHER's slot, and a chart
    // cannot stand in a slot narrower than a chart — so that pair never lights.
    const centre = centreOf(rect)
    if (contains(centre, point.x, point.y)) {
      if (
        !meetsMinimumSize(source.type, candidate.position) ||
        !meetsMinimumSize(candidate.type, source.position)
      ) {
        return null
      }
      return { kind: 'swap', zone: centre, targetId: candidate.id }
    }

    // Anywhere else inside it: an insert against the nearest wall. Both halves
    // have to be big enough for what will stand in them, so a window with no
    // room to give is a window that cannot be dropped on off-centre.
    const side = nearestSide(rect, point.x, point.y)
    const halves = splitSlot(candidate.position, side)
    if (!halves) return null
    const [near, far] = halves
    if (!meetsMinimumSize(source.type, near) || !meetsMinimumSize(candidate.type, far)) return null
    return { kind: 'insert', zone: halfOf(rect, side), targetId: candidate.id, side }
  }

  // Over nobody: the cells under the outline, if they are free. `settlePosition`
  // answers where the window comes to REST rather than where it was let go —
  // the desk is vertically compacted, and an outline drawn over a gap it would
  // fall straight out of is a promise the drop cannot keep.
  const size = { w: source.position.w, h: source.position.h }
  const cell = cellUnder(ghost, size, geometry)
  const settled = settlePosition(windows, { ...cell, ...size }, source.id)
  if (!settled) return null
  // Back where it started is not a move. Nothing lights, so nothing claims that
  // releasing here would change the desk.
  if (settled.x === source.position.x && settled.y === source.position.y) return null
  return { kind: 'place', zone: rectOf(settled, geometry), at: settled }
}

export function useWindowMove({ hostRef, width, rowHeight, margin }: Params): WindowMove {
  const windows = useWorkspaceStore((st) => st.workspace.windows)
  const swapWindows = useWorkspaceStore((st) => st.swapWindows)
  const insertWindowBeside = useWorkspaceStore((st) => st.insertWindowBeside)
  const moveWindow = useWorkspaceStore((st) => st.moveWindow)

  const [state, setState] = useState<MoveState | null>(null)

  // The gesture reads from refs, not from state: the listeners below are
  // registered once per drag and would otherwise close over the desk as it was
  // when the drag began.
  const live = useRef<{ windows: readonly FinancialWindow[]; state: MoveState | null }>({
    windows,
    state: null,
  })
  live.current.windows = windows
  const grabOffset = useRef<{ x: number; y: number }>({ x: 0, y: 0 })

  const geometry = gridGeometry(width, rowHeight, margin)
  const geometryRef = useRef(geometry)
  geometryRef.current = geometry

  /** Pointer position in the grid's own coordinates — scrolled content
   *  included, because a desk taller than the screen is a real desk. */
  const localPoint = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } | null => {
      const host = hostRef.current
      if (!host) return null
      const box = host.getBoundingClientRect()
      return {
        x: clientX - box.left + host.scrollLeft,
        y: clientY - box.top + host.scrollTop,
      }
    },
    [hostRef],
  )

  const finish = useCallback(
    (commit: boolean): void => {
      const current = live.current.state
      live.current.state = null
      setState(null)
      const drop = current?.drop
      if (!commit || !current || !drop) return

      if (drop.kind === 'swap') {
        swapWindows({ windowId: current.windowId, withWindowId: drop.targetId })
        return
      }
      if (drop.kind === 'insert') {
        insertWindowBeside({
          windowId: current.windowId,
          besideWindowId: drop.targetId,
          side: drop.side,
        })
        return
      }
      moveWindow(current.windowId, drop.at.x, drop.at.y)
    },
    [insertWindowBeside, moveWindow, swapWindows],
  )

  const start = useCallback(
    (windowId: string, event: ReactPointerEvent<HTMLElement>): void => {
      // Only the primary button, and never over a control that lives in the
      // header — the close button and the pickers are not handles.
      if (event.button !== 0) return
      const source = live.current.windows.find((w) => w.id === windowId)
      const point = localPoint(event.clientX, event.clientY)
      if (!source || !point) return

      event.preventDefault()
      const rect = rectOf(source.position, geometryRef.current)
      grabOffset.current = { x: point.x - rect.left, y: point.y - rect.top }

      const next: MoveState = { windowId, ghost: rect, drop: null }
      live.current.state = next
      setState(next)
    },
    [localPoint],
  )

  useEffect(() => {
    if (state === null) return

    function onMove(event: PointerEvent): void {
      const current = live.current.state
      const point = localPoint(event.clientX, event.clientY)
      if (!current || !point) return

      const source = live.current.windows.find((w) => w.id === current.windowId)
      if (!source) return

      const ghost: Rect = {
        left: point.x - grabOffset.current.x,
        top: point.y - grabOffset.current.y,
        width: current.ghost.width,
        height: current.ghost.height,
      }

      const next: MoveState = {
        windowId: current.windowId,
        ghost,
        drop: dropAt(point, ghost, source, live.current.windows, geometryRef.current),
      }
      live.current.state = next
      setState(next)
    }

    function onUp(): void {
      finish(true)
    }

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      finish(false)
    }

    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
    document.addEventListener('pointercancel', onUp)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
      document.removeEventListener('pointercancel', onUp)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [finish, localPoint, state])

  const drop = state?.drop ?? null

  return {
    movingId: state?.windowId ?? null,
    targetId: drop && drop.kind !== 'place' ? drop.targetId : null,
    state,
    start,
  }
}

/** What the lit region promises, in one word. */
const DROP_LABELS: Record<Drop['kind'], string> = {
  swap: 'swap',
  insert: 'insert',
  place: 'move',
}

/**
 * What the gesture looks like: an outline under the cursor, and the region the
 * window would occupy if it were released now, lit.
 *
 * The lit region is the actual result rather than a decoration on the whole
 * window — "off-centre means something else" has to be visible while you are
 * off centre, not learned by releasing and watching the desk do something you
 * did not ask for. Where nothing is lit, nothing will happen.
 */
export function MoveOverlay({ move }: { move: WindowMove }): JSX.Element | null {
  if (!move.state) return null
  const { ghost, drop } = move.state

  return (
    <div className="move-layer" data-testid="move-layer">
      {drop ? (
        <div
          className="move-target"
          data-kind={drop.kind}
          data-testid="move-target"
          style={{
            left: drop.zone.left,
            top: drop.zone.top,
            width: drop.zone.width,
            height: drop.zone.height,
          }}
        >
          <span className="move-target-label">{DROP_LABELS[drop.kind]}</span>
        </div>
      ) : null}

      <div
        className="move-ghost"
        data-armed={drop !== null || undefined}
        data-testid="move-ghost"
        style={{ left: ghost.left, top: ghost.top, width: ghost.width, height: ghost.height }}
      />
    </div>
  )
}
