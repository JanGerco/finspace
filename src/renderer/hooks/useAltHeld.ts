// Alt-as-a-modifier, tracked globally.
//
// The grid's drag surface is the whole window MINUS the regions that own the
// pointer for themselves — a chart pans, a table is selected from. Holding Alt
// suspends that exclusion so every pixel of every window is grabbable, which is
// the only way "drag it from anywhere" can be literally true without taking the
// chart's own gesture away from it.
//
// Two details are load-bearing and neither is obvious:
//
//   * `frozen`. Changing the drag surface underneath a gesture already in
//     flight is a bug waiting to happen, so the grid freezes this for the
//     duration of a drag. The ref keeps tracking reality while frozen and the
//     state resyncs on release — otherwise releasing Alt mid-drag would leave
//     the desk stuck in grab-anywhere mode with no key held.
//   * Alt+Tab never delivers a keyup. Every path out of the window clears.

import { useEffect, useRef, useState } from 'react'

export function useAltHeld(frozen = false): boolean {
  const [held, setHeld] = useState(false)

  // What the keyboard actually says, kept current even while `held` is pinned.
  const actual = useRef(false)
  const frozenRef = useRef(frozen)
  frozenRef.current = frozen

  useEffect(() => {
    function apply(next: boolean): void {
      actual.current = next
      if (!frozenRef.current) setHeld(next)
    }

    function onKeyDown(e: KeyboardEvent): void {
      // A bare Alt press reaches for the menu bar on Windows. This app draws
      // its own titlebar and has no menu to reach, so swallow it rather than
      // let the first Alt-drag of a session lose focus to nothing.
      if (e.key === 'Alt') e.preventDefault()
      apply(e.altKey)
    }

    // Read `altKey` rather than the key name: Alt+Shift releases report a key
    // of 'Shift' while Alt is still down, and trusting the name drops the mode.
    function onKeyUp(e: KeyboardEvent): void {
      apply(e.altKey)
    }

    function release(): void {
      actual.current = false
      setHeld(false)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', release)
    document.addEventListener('visibilitychange', release)

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', release)
      document.removeEventListener('visibilitychange', release)
    }
  }, [])

  // The gesture ended: whatever the keyboard did while we were pinned, adopt it.
  useEffect(() => {
    if (!frozen) setHeld(actual.current)
  }, [frozen])

  return held
}
