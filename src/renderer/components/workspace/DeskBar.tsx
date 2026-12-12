// The desk bar — what the desk is pointed at, how it is tiled, and a way
// to put a window on it, without asking the agent for any of the three.
//
// The agent is still the primary control surface. But "anything the agent can
// do should also be possible manually" is not a nicety for a terminal: a trader
// who wants one more order book should not have to compose a sentence about it,
// and switching asset — the single most common thing anyone does here — should
// be one visible click, not a menu you first have to know is a menu.
//
// Both controls go through the store, so they land in the same reducer as
// `create_window` and `set_workspace_context`: the layout engine picks the
// slot, following windows follow, pinned ones do not.

import type { JSX } from 'react'
import {
  FINANCIAL_WINDOW_TYPES,
  MAX_WINDOWS,
  WINDOW_TYPE_LABELS,
  isSymbolPinned,
} from '@shared/workspace'
import type { FinancialWindowType } from '@shared/workspace'
import { Menu } from '@/components/ui/Menu'
import type { MenuOption } from '@/components/ui/Menu'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { WorkspaceSymbolSwitch } from './ContextPickers'
import { LayoutMenu } from './LayoutMenu'

const ADD_OPTIONS: readonly MenuOption<FinancialWindowType>[] = FINANCIAL_WINDOW_TYPES.map(
  (type) => ({ value: type, label: WINDOW_TYPE_LABELS[type] }),
)

export function DeskBar(): JSX.Element {
  const count = useWorkspaceStore((st) => st.workspace.windows.length)
  const pinned = useWorkspaceStore(
    (st) => st.workspace.windows.filter((window) => isSymbolPinned(window)).length,
  )
  const createWindow = useWorkspaceStore((st) => st.createWindow)

  // The reducer rejects the thirteenth window rather than growing the desk, and
  // nothing in the shell surfaces a rejected manual action yet. So the control
  // states the ceiling instead of running into it.
  const full = count >= MAX_WINDOWS

  return (
    <div className="desk-bar" data-testid="desk-bar">
      <span className="t-label">Symbol</span>
      <WorkspaceSymbolSwitch />

      <div className="desk-bar-rule" aria-hidden />

      <LayoutMenu />

      <Menu
        label="Add a window"
        title={
          full
            ? 'The desk is full at ' + MAX_WINDOWS + ' windows — close one first'
            : 'Add a window to the desk'
        }
        options={ADD_OPTIONS}
        onSelect={(type) => createWindow({ type })}
        className="btn"
        disabled={full}
        testId="add-window"
      >
        + Add window
      </Menu>

      <div className="flex-1" />

      {/* Said out loud, because the alternative is a trader clicking SOL,
          watching two windows stay on BTC, and reading that as a bug. The
          title points at the control that undoes it. */}
      {pinned > 0 ? (
        <span
          className="t-hint"
          title="Pinned windows keep their own symbol — change it in the window header"
          data-testid="pinned-count"
        >
          {pinned} pinned
        </span>
      ) : null}

      <span className="t-hint" data-testid="window-count">
        {count} / {MAX_WINDOWS} windows
      </span>
    </div>
  )
}
