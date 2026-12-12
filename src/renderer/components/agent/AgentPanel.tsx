// The agent rail — the surface the user talks to, and the most
// prominent thing in the app.
//
// Prominent through position and space: it owns a full-height rail and the
// transcript takes every pixel the composer does not. It is not prominent
// through colour, because in a room full of red and green numbers the one
// control surface that must never compete for attention is this one.
//
// It is also the ONLY such surface, deliberately. An agent window on the grid
// was tried and removed: it showed the same conversation from the same store,
// which cost a quarter of the desk to duplicate something already permanently
// on screen. The desk is for market data.
//
// The turn protocol itself lives in `useAgentLoop`, so what is left here is
// layout and the three words of status.

import type { JSX, RefObject } from 'react'
import { cn } from '../../lib/cn'
import { useAgentStore } from '../../stores/agentStore'
import { useAgentLoop } from './useAgentLoop'
import { Composer } from './Composer'
import { Transcript } from './Transcript'

export interface AgentPanelProps {
  /** Closes the rail this panel fills, if it is in one that closes.
   *
   *  In the HEADER, not only in the top bar. A control for a panel belongs on
   *  the panel: the top-bar twin is how you get the rail back once it is gone,
   *  and hunting the far corner of the window for the way to dismiss the thing
   *  under your cursor is the reason nobody found it. */
  onHide?: () => void
  /** Threaded straight through to the `Composer`'s textarea, so `Ctrl+Enter`
   *  has something real to focus. The panel does not read it. */
  composerRef?: RefObject<HTMLTextAreaElement | null>
}

export function AgentPanel({ onHide, composerRef }: AgentPanelProps = {}): JSX.Element {
  const turns = useAgentStore((st) => st.turns)
  const { busy, bridgeAttached, send, cancel } = useAgentLoop()

  const status = describeStatus(busy, bridgeAttached)

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="agent-panel">
      <div className="win-header">
        <span className="t-label text-[rgb(var(--fg-muted))]">Agent</span>
        <div className="flex-1" />
        <span className={cn('dot', status.dot)} aria-hidden />
        <span className="t-hint" data-testid="agent-status">
          {status.label}
        </span>
        {onHide ? (
          <button
            type="button"
            className="win-close"
            onClick={onHide}
            aria-label="Hide the agent"
            title="Hide the agent — full width for the desk"
            data-testid="agent-hide"
          >
            &rsaquo;&rsaquo;
          </button>
        ) : null}
      </div>

      <Transcript turns={turns} />

      <div className="shrink-0 border-t border-[rgb(var(--border))] p-3">
        {!bridgeAttached ? (
          <p className="t-hint m-0" data-testid="agent-no-bridge">
            (the desktop bridge is not attached — restart FinSpace)
          </p>
        ) : (
          <Composer busy={busy} onSend={send} onCancel={cancel} inputRef={composerRef} />
        )}
      </div>
    </div>
  )
}

function describeStatus(busy: boolean, attached: boolean): { dot: string; label: string } {
  if (busy) return { dot: 'dot-warn', label: 'working' }
  if (!attached) return { dot: '', label: 'no bridge' }
  // No key state to report — the agent runs on the user's Claude Code login.
  return { dot: 'dot-ok', label: 'ready' }
}
