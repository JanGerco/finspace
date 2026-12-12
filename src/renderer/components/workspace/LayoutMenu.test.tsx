import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { GRID_COLS, GRID_VIEWPORT_ROWS, LAYOUT_TEMPLATES } from '@shared/workspace'
import { emptyWorkspace, workspaceWith } from '@shared/workspace/test-support'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { LayoutMenu } from './LayoutMenu'

const store = (): ReturnType<typeof useWorkspaceStore.getState> => useWorkspaceStore.getState()

function covered(): number {
  return store().workspace.windows.reduce((total, w) => total + w.position.w * w.position.h, 0)
}

beforeEach(() => {
  store().replaceWorkspace(
    workspaceWith({ type: 'chart' }, { type: 'orderbook' }, { type: 'trades' }),
  )
  store().tile('auto')
})

describe('the layout picker', () => {
  it('offers every template, with the one in force marked', () => {
    render(<LayoutMenu />)
    fireEvent.click(screen.getByTestId('layout'))

    expect(screen.getAllByRole('menuitemradio')).toHaveLength(LAYOUT_TEMPLATES.length)
    expect(screen.getByTestId('layout-option-auto').getAttribute('aria-checked')).toBe('true')
  })

  // The thumbnail is the template's own geometry, scaled — not a drawing of
  // one. A picture that could disagree with what clicking it does would be
  // worse than no picture.
  it('draws one slot per window on the desk', () => {
    render(<LayoutMenu />)
    fireEvent.click(screen.getByTestId('layout'))

    for (const template of LAYOUT_TEMPLATES) {
      const preview = screen.getByTestId(`layout-preview-${template}`)
      expect(preview.querySelectorAll('.tpl-cell')).toHaveLength(3)
    }
  })

  it('tiles the desk to fill the screen when one is picked', () => {
    render(<LayoutMenu />)
    fireEvent.click(screen.getByTestId('layout'))
    fireEvent.click(screen.getByTestId('layout-option-rows'))

    expect(store().layoutTemplate).toBe('rows')
    expect(covered()).toBe(GRID_COLS * GRID_VIEWPORT_ROWS)
    for (const window of store().workspace.windows) {
      expect(window.position.w).toBe(GRID_COLS)
    }
  })

  it('has nothing to offer on an empty desk, and says so', () => {
    store().replaceWorkspace(emptyWorkspace())
    render(<LayoutMenu />)

    const trigger = screen.getByTestId('layout')
    expect(trigger.hasAttribute('disabled')).toBe(true)
    expect(trigger.getAttribute('title')).toContain('add a window first')
  })
})
