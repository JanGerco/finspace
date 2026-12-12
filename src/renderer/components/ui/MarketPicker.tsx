// A picker for a list nobody can scroll.
//
// `Menu.tsx` is the right control for a closed vocabulary — six timeframes, six
// layouts — and the wrong one for several hundred markets: it draws every
// option, walks focus between them, and has no way to narrow. So this is the
// searchable variant, and it is a COMBOBOX for the same
// reason `CommandPalette` is: focus stays in the text field, because the next
// keystroke has to keep filtering.
//
// What is reused rather than re-invented: the `.menu` surface and `.menu-item`
// rows, the portal (a header clips its overflow, so a menu drawn in place is a
// menu cut in half), the measure-then-place pass that keeps a tall list on
// screen, and dismissal on Escape, on a click outside, and on the grid
// scrolling underneath. What is not reused is `Menu` itself — see the note at
// the top of `CommandPalette.tsx`, which made the same call for the same
// reason. There is no third menu primitive here either.
//
// It renders no market it was not told about. `searchSymbols` reads the loaded
// universe, and while that universe is null the panel says so instead of
// pretending the venue lists nothing.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { JSX, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { clsx } from 'clsx'
import type { Symbol } from '@shared/primitives'
import { searchSymbols, symbolUniverse } from '@shared/symbol-universe'

/** Rows drawn at once. Enough that a two-letter query shows what it found,
 *  short enough that the panel is a panel rather than a page. */
const ROWS = 12

/** Gap between trigger and panel, px — the 4px base unit, as `Menu` uses. */
const OFFSET = 4

/** Keeps the panel off the viewport edge when its trigger sits near one. */
const EDGE = 4

export interface MarketPickerProps {
  /** Names the control for screen readers, and titles it on hover. */
  label: string
  title?: string
  /** The value in force. `'workspace'` marks the follow row when one is
   *  offered; anything else is a market. */
  value: string
  onSelect: (value: string) => void
  /**
   * Offered as the first row, above the markets.
   *
   * A window picker needs it and the desk picker does not: following is a state
   * a trader has to be able to get back TO, and it is not a market, so it
   * cannot come out of a search over markets.
   */
  follow?: { label: string; hint: string }
  /** The trigger's content — the resolved symbol, plus a pin mark. */
  children: ReactNode
  className?: string
  align?: 'start' | 'end'
  testId?: string
}

export function MarketPicker({
  label,
  title,
  value,
  onSelect,
  follow,
  children,
  className,
  align = 'start',
  testId,
}: MarketPickerProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const universe = symbolUniverse()

  const rows = useMemo<{ value: string; label: string; hint?: string }[]>(() => {
    const markets = searchSymbols(query, ROWS).map((symbol) => ({
      value: symbol as string,
      label: symbol as string,
    }))
    // The follow row is not searched over — it is the escape from the list, not
    // a member of it — but it is hidden once a query has narrowed to markets,
    // because a trader typing "hy" is not looking for it.
    const head =
      follow === undefined || query.trim() !== ''
        ? []
        : [{ value: 'workspace', label: follow.label, hint: follow.hint }]
    return [...head, ...markets]
  }, [follow, query])

  const close = useCallback((refocus: boolean): void => {
    setOpen(false)
    if (refocus) triggerRef.current?.focus()
  }, [])

  // Every open starts clean, for the reason the palette does: a picker that
  // remembers the last query makes the second use slower than the first.
  useEffect(() => {
    if (!open) return
    setQuery('')
    setAt(0)
  }, [open])

  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    const trigger = triggerRef.current
    const panel = panelRef.current
    if (!trigger || !panel) return

    const t = trigger.getBoundingClientRect()
    const p = panel.getBoundingClientRect()

    const wanted = align === 'end' ? t.right - p.width : t.left
    const left = Math.max(EDGE, Math.min(wanted, Math.max(EDGE, window.innerWidth - p.width - EDGE)))
    const below = t.bottom + OFFSET
    const above = t.top - p.height - OFFSET
    const top = below + p.height > window.innerHeight - EDGE && above >= EDGE ? above : below

    setPos({ top, left })
    inputRef.current?.focus()
  }, [open, align])

  useEffect(() => {
    if (!open) return

    function onMouseDown(event: MouseEvent): void {
      const target = event.target as Node | null
      if (target === null) return
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(false)
    }
    // A panel positioned once against a trigger that scrolls with the grid is a
    // panel that drifts off its control. Closing beats tracking.
    function onViewportChange(): void {
      setOpen(false)
    }

    document.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open])

  const active = rows.length === 0 ? -1 : Math.min(at, rows.length - 1)

  function pick(next: string): void {
    close(true)
    onSelect(next)
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    switch (event.key) {
      case 'Escape':
        // Stopped so escaping the picker does not also dismiss whatever it was
        // opened from — the same reason `Menu` stops it.
        event.stopPropagation()
        close(true)
        return
      case 'ArrowDown':
        event.preventDefault()
        setAt((was) => (rows.length === 0 ? 0 : (Math.min(was, rows.length - 1) + 1) % rows.length))
        return
      case 'ArrowUp':
        event.preventDefault()
        setAt((was) =>
          rows.length === 0 ? 0 : (Math.min(was, rows.length - 1) - 1 + rows.length) % rows.length,
        )
        return
      case 'Enter': {
        event.preventDefault()
        const row = rows[active]
        if (row !== undefined) pick(row.value)
        return
      }
      default:
        return
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={clsx(className, open && 'is-open')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={title ?? label}
        onClick={() => setOpen((was) => !was)}
        data-testid={testId}
      >
        {children}
        <span aria-hidden className="pick-caret">
          ▾
        </span>
      </button>

      {open
        ? createPortal(
            <div
              ref={panelRef}
              role="dialog"
              aria-label={label}
              className="menu flex w-[220px] flex-col gap-1 p-2"
              style={{
                top: pos?.top ?? 0,
                left: pos?.left ?? 0,
                visibility: pos === null ? 'hidden' : 'visible',
              }}
              onKeyDown={onKeyDown}
              data-testid={testId === undefined ? undefined : testId + '-menu'}
            >
              <input
                ref={inputRef}
                className="field w-full"
                role="combobox"
                aria-expanded
                aria-controls={`${testId ?? 'market'}-rows`}
                aria-label="Search markets"
                placeholder="Search markets"
                spellCheck={false}
                autoComplete="off"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setAt(0)
                }}
                data-testid={testId === undefined ? undefined : testId + '-search'}
              />

              {universe === null ? (
                <p className="t-hint px-2" data-testid="market-universe-missing">
                  The market list is unavailable — the venue could not be reached.
                </p>
              ) : null}

              <div
                id={`${testId ?? 'market'}-rows`}
                role="listbox"
                aria-label={label}
                className="max-h-[40vh] overflow-y-auto"
              >
                {rows.map((row, index) => (
                  <button
                    key={row.value}
                    type="button"
                    role="option"
                    aria-selected={index === active}
                    className={clsx(
                      'menu-item w-full',
                      index === active && 'bg-[rgb(var(--bg-selected))] text-[rgb(var(--fg))]',
                    )}
                    data-checked={row.value === value || undefined}
                    onMouseMove={() => setAt(index)}
                    onClick={() => pick(row.value)}
                    data-testid={
                      testId === undefined ? undefined : testId + '-option-' + row.value
                    }
                  >
                    <span className="menu-item-label">{row.label}</span>
                    {row.hint === undefined ? null : (
                      <span className="menu-item-hint">{row.hint}</span>
                    )}
                  </button>
                ))}

                {rows.length === 0 ? (
                  <p className="t-hint px-2 py-1" data-testid="market-empty">
                    No market matches.
                  </p>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}

/** Re-exported so callers can type an `onSelect` that yields a market. The
 *  picker itself speaks strings, because `'workspace'` is one of its values and
 *  is not a market. */
export type MarketChoice = 'workspace' | Symbol
