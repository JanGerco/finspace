// Grid units to pixels, in one place.
//
// Two gestures the grid does NOT own — dragging a seam and moving a window —
// have to draw and hit-test against the same cells react-grid-layout renders.
// Both go through here, and here goes through the library's own column maths,
// so a change to either formula cannot leave one of them behind.
//
// Nothing in this file decides anything about layout. It converts, and that is
// all — the geometry that MEANS something lives in `@shared/workspace/layout`.

import { calcGridColWidth } from 'react-grid-layout/core'
import { GRID_COLS, GRID_MAX_ROWS } from '@shared/workspace'
import type { SplitSide, WindowPosition } from '@shared/workspace'

export interface GridGeometry {
  colWidth: number
  rowHeight: number
  margin: [number, number]
}

/** A rectangle in the grid host's own coordinates — origin at the top-left of
 *  the scrollable content, not of the viewport. */
export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export function gridGeometry(
  width: number,
  rowHeight: number,
  margin: [number, number],
): GridGeometry {
  return {
    colWidth: calcGridColWidth({
      margin,
      containerPadding: [0, 0],
      containerWidth: width,
      cols: GRID_COLS,
      rowHeight,
      maxRows: GRID_MAX_ROWS,
    }),
    rowHeight,
    margin,
  }
}

/** One grid step along an axis: the cell plus the gutter that follows it. */
export function step(geometry: GridGeometry, axis: 'x' | 'y'): number {
  return axis === 'x'
    ? geometry.colWidth + geometry.margin[0]
    : geometry.rowHeight + geometry.margin[1]
}

/** Where a window is drawn. Matches `calcGridItemPosition`: cells are spaced by
 *  a step, and a span of n covers n cells plus the n-1 gutters between them. */
export function rectOf(position: WindowPosition, geometry: GridGeometry): Rect {
  return {
    left: step(geometry, 'x') * position.x,
    top: step(geometry, 'y') * position.y,
    width: geometry.colWidth * position.w + geometry.margin[0] * Math.max(0, position.w - 1),
    height: geometry.rowHeight * position.h + geometry.margin[1] * Math.max(0, position.h - 1),
  }
}

export function contains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height
}

/**
 * The middle of a rectangle — the region a drop has to land in to mean
 * something.
 *
 * Half the width and half the height, centred. Big enough to hit without aiming
 * on the smallest window the grid allows, and small enough that the edges of a
 * window stay a place you can drop on by accident and have nothing happen.
 */
export function centreOf(rect: Rect): Rect {
  return {
    left: rect.left + rect.width / 4,
    top: rect.top + rect.height / 4,
    width: rect.width / 2,
    height: rect.height / 2,
  }
}

/** Grow a rectangle by half a gutter on every side, so the gap between two
 *  windows belongs to the nearer of them. A drop aimed at the wall between A
 *  and B is aimed at that wall, not at eight pixels of background. */
export function inflate(rect: Rect, geometry: GridGeometry): Rect {
  const dx = geometry.margin[0] / 2
  const dy = geometry.margin[1] / 2
  return {
    left: rect.left - dx,
    top: rect.top - dy,
    width: rect.width + dx * 2,
    height: rect.height + dy * 2,
  }
}

/**
 * Which wall of a rectangle a point is nearest, as a fraction of the way
 * across rather than in pixels.
 *
 * Fractions, so the bands are the same share of a window whatever size it is:
 * a four-column stats panel and a nine-column chart both hand out the same
 * quarter of themselves, and the gesture does not have to be re-learned per
 * window.
 */
export function nearestSide(rect: Rect, x: number, y: number): SplitSide {
  const left = (x - rect.left) / rect.width
  const top = (y - rect.top) / rect.height
  const distances: [SplitSide, number][] = [
    ['left', left],
    ['right', 1 - left],
    ['top', top],
    ['bottom', 1 - top],
  ]
  return distances.reduce((best, entry) => (entry[1] < best[1] ? entry : best))[0]
}

/** The half of a rectangle against one of its walls — what an inserted window
 *  will occupy, drawn before it does. */
export function halfOf(rect: Rect, side: SplitSide): Rect {
  const w = rect.width / 2
  const h = rect.height / 2
  switch (side) {
    case 'left':
      return { ...rect, width: w }
    case 'right':
      return { ...rect, left: rect.left + w, width: w }
    case 'top':
      return { ...rect, height: h }
    case 'bottom':
      return { ...rect, top: rect.top + h, height: h }
  }
}

/** The cell a loose rectangle is over, rounded to the nearest one and pulled
 *  back inside the twelve columns when it hangs off the end. */
export function cellUnder(rect: Rect, size: { w: number; h: number }, geometry: GridGeometry): {
  x: number
  y: number
} {
  const x = Math.round(rect.left / step(geometry, 'x'))
  const y = Math.round(rect.top / step(geometry, 'y'))
  return {
    x: Math.max(0, Math.min(GRID_COLS - size.w, x)),
    y: Math.max(0, y),
  }
}
