// The layout picker — Windows 11's snap layouts, for a desk.
//
// The thumbnails are not drawings. Each one is the actual output of
// `templateSlots` for the windows currently on the desk, scaled into 68×44px,
// so the picture cannot disagree with what clicking it does: five windows
// preview as five slots, and a template that will overflow the screen previews
// as a picture taller than its frame.
//
// Every template tiles the full viewport. That is the point of picking one at
// all — the desk stops being windows sitting on a background and becomes the
// screen, divided.

import type { JSX } from 'react'
import {
  GRID_COLS,
  GRID_VIEWPORT_ROWS,
  LAYOUT_TEMPLATES,
  LAYOUT_TEMPLATE_LABELS,
  templateSlots,
} from '@shared/workspace'
import type { FinancialWindowType, LayoutTemplate } from '@shared/workspace'
import { Menu } from '@/components/ui/Menu'
import type { MenuOption } from '@/components/ui/Menu'
import { useWorkspaceStore } from '@/stores/workspaceStore'

export function LayoutMenu(): JSX.Element {
  // The windows array, mapped in the render body — a selector that MAPS returns
  // a fresh array every call, which zustand reads as a change and React reads
  // as an infinite loop.
  const windows = useWorkspaceStore((st) => st.workspace.windows)
  const types = windows.map((window) => window.type)
  const template = useWorkspaceStore((st) => st.layoutTemplate)
  const tile = useWorkspaceStore((st) => st.tile)

  const options: MenuOption<LayoutTemplate>[] = LAYOUT_TEMPLATES.map((value) => ({
    value,
    label: LAYOUT_TEMPLATE_LABELS[value],
    preview: <TemplatePreview types={types} template={value} />,
  }))

  return (
    <Menu
      label="Layout"
      title={
        windows.length === 0
          ? 'Nothing to tile yet — add a window first'
          : 'Tile the desk so the windows fill the screen'
      }
      options={options}
      value={template}
      onSelect={tile}
      variant="tiles"
      className="btn"
      disabled={windows.length === 0}
      testId="layout"
    >
      Layout
    </Menu>
  )
}

/** One template, drawn from its own geometry. */
function TemplatePreview({
  types,
  template,
}: {
  types: readonly FinancialWindowType[]
  template: LayoutTemplate
}): JSX.Element {
  const slots = templateSlots(types, template)

  // Scaled against the viewport, not against the desk: a template whose
  // minimums do not fit one screen should LOOK like it does not fit, rather
  // than being quietly shrunk until it does.
  const rows = Math.max(GRID_VIEWPORT_ROWS, ...slots.map((slot) => slot.y + slot.h))

  return (
    <span className="tpl" aria-hidden data-testid={`layout-preview-${template}`}>
      {slots.map((slot, index) => (
        <span
          key={index}
          className="tpl-cell"
          style={{
            left: `calc(${(slot.x / GRID_COLS) * 100}% + 1px)`,
            top: `calc(${(slot.y / rows) * 100}% + 1px)`,
            width: `calc(${(slot.w / GRID_COLS) * 100}% - 2px)`,
            height: `calc(${(slot.h / rows) * 100}% - 2px)`,
          }}
        />
      ))}
    </span>
  )
}
