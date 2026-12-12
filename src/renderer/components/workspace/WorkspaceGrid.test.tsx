import { describe, expect, it } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { WorkspaceGrid } from './WorkspaceGrid'

/** The grid host renders regardless of measured width, so it is the one part
 *  of the grid a DOM-only renderer can assert against. That is enough for the
 *  thing worth pinning: whether the desk is advertising grab-anywhere. */
function altDown(): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true, bubbles: true }))
  })
}

function altUp(): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false, bubbles: true }))
  })
}

describe('drag surface', () => {
  it('says nothing while no modifier is held', () => {
    render(<WorkspaceGrid />)
    expect(screen.getByTestId('workspace-grid').hasAttribute('data-grab-anywhere')).toBe(false)
  })

  it('marks the desk while Alt suspends the pointer-owned regions', () => {
    render(<WorkspaceGrid />)
    const host = screen.getByTestId('workspace-grid')

    altDown()
    expect(host.hasAttribute('data-grab-anywhere')).toBe(true)

    altUp()
    expect(host.hasAttribute('data-grab-anywhere')).toBe(false)
  })
})
