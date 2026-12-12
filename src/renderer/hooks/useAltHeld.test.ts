import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useAltHeld } from './useAltHeld'

/** The events the browser actually sends. `altKey` is read rather than `key`,
 *  so these mirror that: a Shift release while Alt is still down reports
 *  `key: 'Shift', altKey: true`. */
function keyDown(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { ...init, cancelable: true, bubbles: true })
  act(() => {
    window.dispatchEvent(event)
  })
  return event
}

function keyUp(init: KeyboardEventInit): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keyup', { ...init, bubbles: true }))
  })
}

describe('useAltHeld', () => {
  it('is false until Alt goes down', () => {
    const { result } = renderHook(() => useAltHeld())
    expect(result.current).toBe(false)

    keyDown({ key: 'Alt', altKey: true })
    expect(result.current).toBe(true)

    keyUp({ key: 'Alt', altKey: false })
    expect(result.current).toBe(false)
  })

  it('follows altKey rather than the key name', () => {
    const { result } = renderHook(() => useAltHeld())
    keyDown({ key: 'Alt', altKey: true })

    // Shift pressed and released while Alt is still down. Trusting the key
    // name here would drop the mode mid-gesture.
    keyUp({ key: 'Shift', altKey: true })
    expect(result.current).toBe(true)
  })

  it('swallows the bare Alt press that reaches for the menu bar', () => {
    renderHook(() => useAltHeld())
    expect(keyDown({ key: 'Alt', altKey: true }).defaultPrevented).toBe(true)
    // Alt+something is a shortcut, not a menu reach — leave it alone.
    expect(keyDown({ key: 'f', altKey: true }).defaultPrevented).toBe(false)
  })

  it('releases when the window loses focus, which never sends a keyup', () => {
    const { result } = renderHook(() => useAltHeld())
    keyDown({ key: 'Alt', altKey: true })

    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(result.current).toBe(false)
  })

  it('holds still while frozen, and adopts reality on release', () => {
    const { result, rerender } = renderHook(({ frozen }) => useAltHeld(frozen), {
      initialProps: { frozen: false },
    })

    keyDown({ key: 'Alt', altKey: true })
    expect(result.current).toBe(true)

    // A gesture starts. What is grabbable must not change under it.
    rerender({ frozen: true })
    keyUp({ key: 'Alt', altKey: false })
    expect(result.current).toBe(true)

    // ...and the release the freeze swallowed is not lost: without the resync
    // the desk would be stuck in grab-anywhere mode with no key held.
    rerender({ frozen: false })
    expect(result.current).toBe(false)
  })
})
