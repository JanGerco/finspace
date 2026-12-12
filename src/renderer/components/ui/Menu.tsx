// A one-value picker — the manual half of the choices the agent makes
// with a tool call: which window to add, which symbol a window reads, which
// timeframe a chart draws.
//
// Two things here are not decoration.
//
// It renders into a PORTAL. A window header lives inside `.win`, which clips
// its overflow so a window can never spill over its neighbour; a menu drawn in
// place would be a menu cut off at the header's bottom edge.
//
// Its trigger is a real `<button>`. That is what keeps the grid from reading a
// click on it as the start of a drag — `POINTER_OWNED` in WorkspaceGrid lists
// `button`, so the gesture is cancelled before it begins. Anything here that
// stops being a button starts moving the window instead of opening.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { JSX, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { clsx } from 'clsx'

export interface MenuOption<T extends string> {
  value: T
  label: string
  /** A muted right-hand annotation — what the choice resolves to right now,
   *  never a second label. "Follow desk · BTC" says where BTC comes from. */
  hint?: string
  /** A picture of the choice, drawn above its label. For a layout, this is the
   *  layout itself — which is worth more than any words about it. */
  preview?: ReactNode
}

interface MenuProps<T extends string> {
  /** Names the control for screen readers, and titles it on hover. */
  label: string
  options: readonly MenuOption<T>[]
  /** The option in force, marked in the list. Omitted for a menu whose items
   *  are actions rather than states — "add a chart" is not a value the desk
   *  is currently sitting on. */
  value?: T
  onSelect: (value: T) => void
  /** The trigger's content — a chip, a label, a symbol. */
  children: ReactNode
  /** Classes for the TRIGGER only. The menu surface is deliberately not
   *  themeable: one menu, one look, everywhere it opens. */
  className?: string
  /** Which edge of the trigger the menu lines up with. */
  align?: 'start' | 'end'
  /** `tiles` lays the options out as a grid of pictures instead of a column of
   *  labels — for options you recognise faster than you read. */
  variant?: 'list' | 'tiles'
  disabled?: boolean
  title?: string
  testId?: string
}

/** Gap between trigger and menu, px — the 4px base unit. */
const OFFSET = 4

/** Keeps a menu off the viewport edge when its trigger sits near one. */
const EDGE = 4

/** Both roles, so one keyboard walk serves a value menu and an action menu. */
const ITEMS = '[role="menuitemradio"], [role="menuitem"]'

export function Menu<T extends string>({
  label,
  options,
  value,
  onSelect,
  children,
  className,
  align = 'start',
  variant = 'list',
  disabled = false,
  title,
  testId,
}: MenuProps<T>): JSX.Element {
  const [open, setOpen] = useState(false)

  // Null until measured. The menu renders hidden for one frame so it can be
  // measured against the viewport — placing it from the trigger alone would
  // put a tall menu off the bottom of the screen for any window near the fold.
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const close = useCallback((refocus: boolean): void => {
    setOpen(false)
    if (refocus) triggerRef.current?.focus()
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!trigger || !menu) return

    const t = trigger.getBoundingClientRect()
    const m = menu.getBoundingClientRect()

    const wanted = align === 'end' ? t.right - m.width : t.left
    const left = Math.max(EDGE, Math.min(wanted, Math.max(EDGE, window.innerWidth - m.width - EDGE)))

    const below = t.bottom + OFFSET
    const above = t.top - m.height - OFFSET
    const top = below + m.height > window.innerHeight - EDGE && above >= EDGE ? above : below

    setPos({ top, left })
  }, [open, align])

  // Focus lands on the option in force, not on the first one: a menu opened
  // from the keyboard should start where the desk already is.
  useEffect(() => {
    if (!open || pos === null) return
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(ITEMS) ?? [])
    if (items.length === 0) return
    const checked = items.findIndex((el) => el.getAttribute('aria-checked') === 'true')
    items[checked >= 0 ? checked : 0]?.focus()
  }, [open, pos])

  useEffect(() => {
    if (!open) return

    function onMouseDown(event: MouseEvent): void {
      const target = event.target as Node | null
      if (target === null) return
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return
      // Stopped here so escaping a menu does not also dismiss whatever the menu
      // was opened from — the account popover, in the shell's case.
      event.stopPropagation()
      close(true)
    }

    // A menu is positioned once, against a trigger that scrolls with the grid.
    // Rather than track it, close: a menu that has drifted off the control it
    // belongs to is worse than one that went away.
    function onViewportChange(): void {
      setOpen(false)
    }

    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open, close])

  function walk(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(ITEMS) ?? [])
    if (items.length === 0) return
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    const step = event.key === 'ArrowDown' ? 1 : -1
    const next = (at + step + items.length) % items.length
    items[next]?.focus()
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={clsx(className, open && 'is-open')}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={title ?? label}
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
        data-testid={testId}
      >
        {children}
        {/* The caret is the whole discoverability story for a picker that
            otherwise looks like the value it shows. It is drawn at REST, not on
            hover: a control you have to touch to find out is a control nobody
            finds. */}
        <span aria-hidden className="pick-caret">
          ▾
        </span>
      </button>

      {open
        ? createPortal(
            <div
              ref={menuRef}
              role="menu"
              aria-label={label}
              className={clsx('menu', variant === 'tiles' && 'menu-tiles')}
              style={{
                top: pos?.top ?? 0,
                left: pos?.left ?? 0,
                visibility: pos === null ? 'hidden' : 'visible',
              }}
              onKeyDown={walk}
              data-testid={testId === undefined ? undefined : testId + '-menu'}
            >
              {options.map((option) => {
                const checked = value !== undefined && option.value === value
                return (
                  <button
                    key={option.value}
                    type="button"
                    role={value === undefined ? 'menuitem' : 'menuitemradio'}
                    aria-checked={value === undefined ? undefined : checked}
                    className="menu-item"
                    data-checked={checked || undefined}
                    onClick={() => {
                      close(true)
                      onSelect(option.value)
                    }}
                    data-testid={
                      testId === undefined ? undefined : testId + '-option-' + option.value
                    }
                  >
                    {option.preview}
                    <span className="menu-item-label">{option.label}</span>
                    {option.hint === undefined ? null : (
                      <span className="menu-item-hint">{option.hint}</span>
                    )}
                  </button>
                )
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
