// The walls between windows, made draggable.
//
// This is the gesture that keeps a tiling a tiling. Pull the boundary between
// the chart and the column beside it and BOTH sides move: the chart takes the
// columns the column gives up, and the desk stays exactly as full as it was.
// Individual resize did not go away — it moved to the corner grips, where it
// is a deliberate act rather than the thing you hit by accident.
//
// Why these are our own elements rather than react-grid-layout's edge handles:
// RGL resizes ONE item and then compacts, which is the opposite of a seam — the
// neighbour would not follow, and a hole would open beside the window that
// grew. The seam is a single reducer action over several windows, so it has to
// be a single gesture over several windows.
//
// The handles live in the 8px gutter between windows and cover no window
// content. They are siblings of the grid items, not children, so nothing here
// can start a window drag.

import { useCallback, useMemo, useRef, useState } from 'react'
import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import { findSeams, seamPosition } from '@shared/workspace'
import type { Seam } from '@shared/workspace'
import { gridGeometry, step } from '@/lib/grid-geometry'
import { useWorkspaceStore } from '@/stores/workspaceStore'

interface SeamHandlesProps {
  /** Measured width of the grid host, from `useContainerWidth`. */
  width: number
  /** The row height the grid is currently drawing with. */
  rowHeight: number
  margin: [number, number]
  /** Told which axis is being dragged, or null when nothing is. The grid uses
   *  it to suspend its transitions — a window easing 200ms behind the cursor
   *  reads as lag, not as polish — and to hold the resize cursor for the whole
   *  gesture rather than only over the 8px strip. */
  onDragChange: (axis: Seam['axis'] | null) => void
}

/** A seam's identity ACROSS a move: everything but the coordinate it is on.
 *  Keying by `at` would unmount the element the moment the drag moved it, and
 *  take the pointer capture with it. */
function keyOf(seam: Seam): string {
  return `${seam.axis}:${seam.from}:${seam.to}:${seam.lowIds[0] ?? ''}`
}

export function SeamHandles({
  width,
  rowHeight,
  margin,
  onDragChange,
}: SeamHandlesProps): JSX.Element | null {
  const windows = useWorkspaceStore((st) => st.workspace.windows)
  const resizeSeam = useWorkspaceStore((st) => st.resizeSeam)

  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const drag = useRef<{ seam: Seam; unit: number; origin: number } | null>(null)

  const seams = useMemo(() => findSeams(windows), [windows])

  // The same conversion the windows are drawn with: a handle that computed its
  // position independently would drift from the pair it sits between the first
  // time either formula changed.
  const geometry = gridGeometry(width, rowHeight, margin)

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, seam: Seam): void => {
      // The gutter belongs to this gesture from here on: no text selection, no
      // grid drag, and the pointer keeps reporting to us past the 8px strip.
      event.preventDefault()
      event.stopPropagation()
      // Optional because a DOM without pointer capture (happy-dom, in the
      // tests) must not take the gesture down with it — the drag still works,
      // it just stops tracking if the pointer leaves the strip.
      event.currentTarget.setPointerCapture?.(event.pointerId)

      drag.current = {
        seam,
        unit: step(geometry, seam.axis),
        origin: seam.axis === 'x' ? event.clientX : event.clientY,
      }
      setDraggingKey(keyOf(seam))
      onDragChange(seam.axis)
    },
    [geometry, onDragChange],
  )

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      const active = drag.current
      if (!active) return

      const travelled = (active.seam.axis === 'x' ? event.clientX : event.clientY) - active.origin
      const target = active.seam.at + Math.round(travelled / active.unit)

      // Where the wall stands NOW, not where it stood when the drag began: each
      // step is applied as its own action, so the reducer has to be told the
      // seam it can currently see.
      const at = seamPosition(useWorkspaceStore.getState().workspace.windows, active.seam)
      if (at === null || at === target) return

      resizeSeam({
        axis: active.seam.axis,
        at,
        from: active.seam.from,
        to: active.seam.to,
        target,
      })
    },
    [resizeSeam],
  )

  const endDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId)
      }
      drag.current = null
      setDraggingKey(null)
      onDragChange(null)
    },
    [onDragChange],
  )

  if (width <= 0 || seams.length === 0) return null

  return (
    <div className="seam-layer" data-testid="seam-layer">
      {seams.map((seam) => {
        const key = keyOf(seam)
        const vertical = seam.axis === 'x'
        const span = seam.to - seam.from

        // The handle IS the gutter: it starts where the low side ends and ends
        // where the high side begins, so it covers no window content at all.
        const style = vertical
          ? {
              left: step(geometry, 'x') * seam.at - margin[0],
              width: margin[0],
              top: step(geometry, 'y') * seam.from,
              height: rowHeight * span + margin[1] * Math.max(0, span - 1),
            }
          : {
              top: step(geometry, 'y') * seam.at - margin[1],
              height: margin[1],
              left: step(geometry, 'x') * seam.from,
              width: geometry.colWidth * span + margin[0] * Math.max(0, span - 1),
            }

        return (
          <div
            key={key}
            role="separator"
            aria-orientation={vertical ? 'vertical' : 'horizontal'}
            aria-label={vertical ? 'Column boundary' : 'Row boundary'}
            className="seam"
            data-axis={seam.axis}
            data-dragging={draggingKey === key || undefined}
            data-testid={`seam-${seam.axis}-${seam.from}-${seam.to}`}
            style={style}
            onPointerDown={(event) => onPointerDown(event, seam)}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          />
        )
      })}
    </div>
  )
}
