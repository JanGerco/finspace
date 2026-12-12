import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { Menu } from './Menu'

const SYMBOLS = [
  { value: 'BTC', label: 'BTC' },
  { value: 'ETH', label: 'ETH' },
  { value: 'SOL', label: 'SOL' },
] as const

function renderMenu(overrides: Partial<Parameters<typeof Menu<string>>[0]> = {}) {
  const onSelect = vi.fn()
  render(
    <Menu
      label="Symbol"
      options={SYMBOLS}
      value="BTC"
      onSelect={onSelect}
      testId="sym"
      {...overrides}
    >
      BTC
    </Menu>,
  )
  return { onSelect }
}

describe('menu', () => {
  it('stays shut until it is asked for', () => {
    renderMenu()
    expect(screen.queryByTestId('sym-menu')).toBeNull()
    expect(screen.getByTestId('sym').getAttribute('aria-expanded')).toBe('false')
  })

  // A picker that looks like the value it shows is a picker nobody finds.
  it('shows it opens something before it is touched', () => {
    renderMenu()
    const caret = screen.getByTestId('sym').querySelector('.pick-caret')
    expect(caret).not.toBeNull()
    expect(caret?.getAttribute('aria-hidden')).toBe('true')
  })

  it('lists every option and marks the one in force', () => {
    renderMenu()
    fireEvent.click(screen.getByTestId('sym'))

    const items = screen.getAllByRole('menuitemradio')
    expect(items.map((el) => el.textContent)).toEqual(['BTC', 'ETH', 'SOL'])
    expect(screen.getByTestId('sym-option-BTC').getAttribute('aria-checked')).toBe('true')
    expect(screen.getByTestId('sym-option-ETH').getAttribute('aria-checked')).toBe('false')
  })

  it('reports the choice and closes', () => {
    const { onSelect } = renderMenu()
    fireEvent.click(screen.getByTestId('sym'))
    fireEvent.click(screen.getByTestId('sym-option-SOL'))

    expect(onSelect).toHaveBeenCalledWith('SOL')
    expect(screen.queryByTestId('sym-menu')).toBeNull()
  })

  it('closes on escape without choosing anything', () => {
    const { onSelect } = renderMenu()
    fireEvent.click(screen.getByTestId('sym'))
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.queryByTestId('sym-menu')).toBeNull()
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('closes when the pointer goes somewhere else', () => {
    renderMenu()
    fireEvent.click(screen.getByTestId('sym'))
    fireEvent.mouseDown(document.body)

    expect(screen.queryByTestId('sym-menu')).toBeNull()
  })

  // The desk bar disables its trigger at the window ceiling, and a disabled
  // control that still opens is a control that lied about being disabled.
  it('does not open while disabled', () => {
    renderMenu({ disabled: true })
    fireEvent.click(screen.getByTestId('sym'))
    expect(screen.queryByTestId('sym-menu')).toBeNull()
  })

  // A menu of ACTIONS has no value in force — nothing may claim to be checked,
  // or "add a chart" reads as "you are currently on chart".
  it('marks nothing when there is no value to be on', () => {
    render(
      <Menu label="Add" options={SYMBOLS} onSelect={vi.fn()} testId="add">
        Add
      </Menu>,
    )
    fireEvent.click(screen.getByTestId('add'))

    expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0)
    expect(screen.getAllByRole('menuitem')).toHaveLength(3)
    expect(screen.getByTestId('add-option-BTC').hasAttribute('aria-checked')).toBe(false)
  })

  it('walks the list with the arrow keys', () => {
    renderMenu()
    fireEvent.click(screen.getByTestId('sym'))
    // Focus opens on the value in force, not on the first row.
    expect(document.activeElement).toBe(screen.getByTestId('sym-option-BTC'))

    fireEvent.keyDown(screen.getByTestId('sym-menu'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByTestId('sym-option-ETH'))

    fireEvent.keyDown(screen.getByTestId('sym-menu'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByTestId('sym-option-BTC'))
  })
})
