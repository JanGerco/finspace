// A saved desk, drawn small.
//
// A card that carries a name and a date tells you which desk it is only if you
// remember what you called it. What a trader actually recognises is the SHAPE
// — chart across the top, book down the right side — so the card draws the
// layout itself, read off the saved workspace at the proportions the real grid
// uses.
//
// It is deliberately not a screenshot. A picture of a desk would be a picture
// of prices from whenever it was taken, and stale numbers that look live are
// the one thing this app must never put on screen. Blocks and type marks
// cannot go stale.

import type { JSX } from 'react'
import { GRID_COLS, GRID_VIEWPORT_ROWS } from '@shared/workspace'
import type { FinancialWindow, FinancialWindowType } from '@shared/workspace'

/** Short marks, because a block 40px wide cannot hold "Time & Sales". The
 *  thumbnail hides them below a size the eye could not read anyway (CSS), so
 *  these are for the blocks big enough to carry one. */
const MARKS: Record<FinancialWindowType, string> = {
  chart: 'CHART',
  'market-stats': 'STATS',
  positions: 'POS',
  orderbook: 'BOOK',
  derivatives: 'DERIV',
  trades: 'TAPE',
}

export function DeskThumbnail({ windows }: { windows: readonly FinancialWindow[] }): JSX.Element {
  if (windows.length === 0) {
    return (
      <div className="thumb thumb-empty" data-testid="desk-thumbnail">
        <span className="t-hint">empty desk</span>
      </div>
    )
  }

  // As tall as the CONTENT, not as the viewport: a full desk scrolls past the
  // fold, and a thumbnail fixed at 20 rows would cut its bottom row off.
  const rows = Math.max(GRID_VIEWPORT_ROWS, ...windows.map((w) => w.position.y + w.position.h))

  return (
    <div
      className="thumb"
      style={{
        gridTemplateColumns: `repeat(${GRID_COLS}, 1fr)`,
        gridTemplateRows: `repeat(${rows}, 1fr)`,
      }}
      data-testid="desk-thumbnail"
    >
      {windows.map((window) => (
        <div
          key={window.id}
          className="thumb-win"
          data-window-type={window.type}
          style={{
            gridColumn: `${window.position.x + 1} / span ${window.position.w}`,
            gridRow: `${window.position.y + 1} / span ${window.position.h}`,
          }}
        >
          <span className="thumb-mark">{MARKS[window.type]}</span>
        </div>
      ))}
    </div>
  )
}
