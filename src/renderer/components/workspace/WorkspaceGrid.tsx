// The grid — draggable, resizable, and driven by the same store the
// agent writes to.
//
// The important detail is what this component does NOT do. It computes no
// geometry and holds no layout state: `layout` is derived from the workspace on
// every render, and a user gesture is reported to the store, which runs it
// through the reducer. The reducer's answer comes back as new props.
//
// So a drag and an agent `move_window` are the same round trip, and a move the
// reducer rejects snaps back — because the rejected position was never state.
//
// This file also owns the GESTURE POLICY: which pixels start a move, which
// grips resize one window, and which of the three gestures belongs to the grid
// at all. Dragging does not: a window is moved by `WindowMove`, which decides
// between swapping with the window under the cursor, cutting that window in
// half to stand beside it, and landing on free cells — react-grid-layout can
// express none of those, and cannot express a drop that changes nothing. Resize stays RGL's, at the corners; the edges are
// seams, and those are `SeamHandles`.

import { useCallback, useMemo, useState } from 'react'
import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import GridLayout, { useContainerWidth, verticalCompactor } from 'react-grid-layout'
import type { Layout, LayoutItem, ResizeHandleAxis } from 'react-grid-layout'
import {
  GRID_COLS,
  GRID_VIEWPORT_ROWS,
  MIN_WINDOW_SIZE,
  isSymbolPinned,
  resolveWindowContext,
} from '@shared/workspace'
import { useAltHeld } from '@/hooks/useAltHeld'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { SeamHandles } from './SeamHandles'
import { MoveOverlay, useWindowMove } from './WindowMove'
import { WindowFrame } from './WindowFrame'
import { WindowBody } from '@/components/windows/WindowBody'

/** Gap between windows, px. Matches the 4px base unit from the identity. */
const MARGIN: [number, number] = [8, 8]

/**
 * The handle: the header strip, and nothing else by default.
 *
 * It was the whole window once, minus a list of regions that own the pointer —
 * the chart canvas, tables, every control. That list is most of a financial
 * window, so "grab it anywhere" was true of the empty parts and false of the
 * parts anyone actually points at: a chart could not be picked up at all.
 * One strip that is never content beats a rule with six exceptions.
 */
const MOVE_HANDLE = '.win-head'

/**
 * Never a handle, wherever it sits. A pointer going down on the close button or
 * a header picker is aimed at that control, not at the window behind it.
 */
const CONTROLS = 'button, input, textarea, select, a, [role="button"]'

/**
 * Which grips resize ONE window.
 *
 * Corners only, and that is the whole design: an EDGE is a wall between
 * this window and its neighbour, and dragging it moves both of them — see
 * `SeamHandles`. The corner is the deliberate way out of the tiling, for when
 * you want this window bigger and are willing to leave a hole beside it.
 *
 * The two TOP corners are still absent, for the reason they always were: the
 * layout is vertically compacted, so a window dragged upward by its own corner
 * is pulled straight back down the instant it is released. The top EDGE is
 * draggable now, as a seam, which is what anyone reaching for that corner
 * actually wanted.
 */
const RESIZE_HANDLES: readonly ResizeHandleAxis[] = ['se', 'sw']

export function WorkspaceGrid(): JSX.Element {
  const workspace = useWorkspaceStore((s) => s.workspace)
  const highlighted = useWorkspaceStore((s) => s.highlighted)
  const resizeWindow = useWorkspaceStore((s) => s.resizeWindow)
  const removeWindow = useWorkspaceStore((s) => s.removeWindow)
  const focusedWindowId = useWorkspaceStore((s) => s.focusedWindowId)
  const focusWindow = useWorkspaceStore((s) => s.focusWindow)

  const { width, containerRef } = useContainerWidth()

  // A seam drag moves several windows at once, every few pixels. The grid's
  // 200ms easing is right for an agent rearranging the desk and wrong for a
  // wall under the cursor, so it is suspended for the length of the gesture.
  const [seamDrag, setSeamDrag] = useState<'x' | 'y' | null>(null)
  const [resizing, setResizing] = useState(false)

  // Derived, never stored. If this were state it would be a second source of
  // truth for geometry, which is the thing the one action layer forbids.
  const layout = useMemo<LayoutItem[]>(
    () =>
      workspace.windows.map((w) => ({
        i: w.id,
        x: w.position.x,
        y: w.position.y,
        w: w.position.w,
        h: w.position.h,
        minW: MIN_WINDOW_SIZE[w.type].w,
        minH: MIN_WINDOW_SIZE[w.type].h,
      })),
    [workspace.windows],
  )

  // Row height is chosen so a full-height window fills the viewport exactly:
  // the grid's vertical unit should mean something on screen, not be a
  // magic constant that happens to look right at one window size.
  const rowHeight = useMemo(() => {
    const host = containerRef.current
    if (!host) return 32
    const usable = host.clientHeight - MARGIN[1] * (GRID_VIEWPORT_ROWS + 1)
    return Math.max(16, Math.floor(usable / GRID_VIEWPORT_ROWS))
  }, [width, workspace.windows.length])

  const move = useWindowMove({ hostRef: containerRef, width, rowHeight, margin: MARGIN })

  // Alt still lifts a window from anywhere — the escape hatch for a desk where
  // the header is behind something, and the reason the grab-anywhere hint is
  // still worth drawing. Frozen for the length of a gesture: what is grabbable
  // must not change halfway through a grab.
  const grabAnywhere = useAltHeld(move.movingId !== null || resizing)

  /**
   * Moving is OURS, not the grid's (`dragConfig.enabled: false`).
   *
   * react-grid-layout drags an item and shoves its neighbours aside as it goes,
   * and once its internal layout has moved there is no way to say "put that
   * back" — only a genuinely different `layout` prop resets it. What a drop
   * here means is decided at the moment it lands, and one of the things it can
   * mean is nothing, so nothing may move before then.
   */
  const dragConfig = useMemo(() => ({ enabled: false }), [])
  const resizeConfig = useMemo(() => ({ handles: RESIZE_HANDLES }), [])

  const beginMove = useCallback(
    (windowId: string, event: ReactPointerEvent<HTMLElement>) => {
      const from = event.target as Element | null
      if (from === null) return
      // A control is aimed at, never dragged from.
      if (from.closest(CONTROLS)) return
      // Off the header, only Alt lifts a window — everywhere else the pointer
      // belongs to a chart to pan or a table to read.
      if (from.closest(MOVE_HANDLE) === null && !grabAnywhere) return
      move.start(windowId, event)
    },
    [grabAnywhere, move],
  )

  // Resize STOP, not onLayoutChange. onLayoutChange also fires for programmatic
  // updates, so routing it back into the store would echo every agent action
  // into a second, redundant mutation.
  const handleResizeStart = useCallback(() => setResizing(true), [])

  const handleResizeStop = useCallback(
    (_all: Layout, _old: LayoutItem | null, item: LayoutItem | null) => {
      setResizing(false)
      if (!item) return
      resizeWindow(item.i, item.w, item.h)
    },
    [resizeWindow],
  )

  return (
    <div
      ref={containerRef}
      className="grid-host"
      // Presentation only: the desk says so when every pixel is grabbable,
      // because a modifier with no visible effect is a modifier nobody trusts.
      data-grab-anywhere={grabAnywhere || undefined}
      data-seam-drag={seamDrag ?? undefined}
      data-testid="workspace-grid"
    >
      {width > 0 && (
        <GridLayout
          className="layout"
          layout={layout}
          width={width}
          gridConfig={{
            cols: GRID_COLS,
            rowHeight,
            margin: MARGIN,
            containerPadding: [0, 0],
          }}
          dragConfig={dragConfig}
          resizeConfig={resizeConfig}
          // Vertical compaction, so closing a window closes the hole rather
          // than leaving the desk pocked with gaps (section 10).
          compactor={verticalCompactor}
          onResizeStart={handleResizeStart}
          onResizeStop={handleResizeStop}
        >
          {workspace.windows.map((w) => {
            const resolved = resolveWindowContext(w, workspace)
            return (
              <div key={w.id}>
                <WindowFrame
                  window={w}
                  resolved={resolved}
                  pinned={isSymbolPinned(w)}
                  highlighted={highlighted.includes(w.id)}
                  focused={focusedWindowId === w.id}
                  moving={move.movingId === w.id}
                  dropTarget={move.targetId === w.id}
                  onClose={() => removeWindow(w.id)}
                  // Before `onMoveStart`, in the same pointer-down: the window
                  // you have just taken hold of is the window the keyboard
                  // should be acting on, whether or not the drag goes anywhere.
                  onFocus={() => focusWindow(w.id)}
                  onMoveStart={(event) => beginMove(w.id, event)}
                >
                  <WindowBody window={w} resolved={resolved} />
                </WindowFrame>
              </div>
            )
          })}
        </GridLayout>
      )}

      {/* Drawn over the grid rather than inside it: a wall belongs to the two
          windows either side of it and to neither of them. */}
      <SeamHandles
        width={width}
        rowHeight={rowHeight}
        margin={MARGIN}
        onDragChange={setSeamDrag}
      />

      {/* The window under the cursor while one is being carried, and the region
          it would occupy if it were let go right now. */}
      <MoveOverlay move={move} />
    </div>
  )
}
