// The turn protocol, lifted out of the panel that used to hold it.
//
// AgentPanel is now layout and three words of status; everything about a TURN —
// opening one, streaming it back, stopping it — is here. The split earns its
// keep even with a single surface: it is what makes the panel a component you
// can read in one screen, and it keeps the event subscription and the send path
// beside each other where their ordering is obvious.

import { useCallback, useEffect, useState } from 'react'
import { useAgentStore } from '@/stores/agentStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { resolveAgentLoopBridge } from './bridge'

export interface AgentLoop {
  /** A turn is in flight. Every visible in-flight state derives from this. */
  busy: boolean
  /** False under the test renderer, and in production if the preload failed to
   *  attach — a surface that offers controls that do nothing is worse than one
   *  that says why. */
  bridgeAttached: boolean
  send: (message: string) => void
  cancel: () => void
}

export function useAgentLoop(): AgentLoop {
  const activeTurnId = useAgentStore((st) => st.activeTurnId)

  // Probed once at mount. In production the preload attaches before React runs,
  // so this cannot go stale; under the test renderer it is genuinely absent.
  const [bridgeAttached] = useState(() => resolveAgentLoopBridge() !== null)

  useEffect(() => {
    const loop = resolveAgentLoopBridge()
    if (!loop) return undefined
    // One listener for every turn; `ingest` demultiplexes on turnId. Read the
    // store through getState rather than closing over the action, so the
    // subscription never has to be torn down and rebuilt mid-turn.
    return loop.onEvent((event) => useAgentStore.getState().ingest(event))
  }, [])

  const send = useCallback((message: string): void => {
    const turnId = useAgentStore.getState().beginTurn(message)
    const loop = resolveAgentLoopBridge()

    if (!loop) {
      useAgentStore.getState().ingest({
        type: 'error',
        turnId,
        message: 'the agent loop is not attached to this window',
      })
      return
    }

    // The workspace travels WITH the request: the renderer's store is the
    // authority while a human is dragging, so main gets a snapshot per turn
    // rather than keeping a second copy that drifts between them.
    void loop
      .send({ turnId, message, workspace: useWorkspaceStore.getState().workspace })
      .then((result) => {
        // The interesting output already arrived as events. This is the safety
        // net for a turn that dies without a terminal one — and settling a
        // settled turn is a no-op, so the ordinary case costs nothing.
        useAgentStore
          .getState()
          .ingest(
            result.ok
              ? { type: 'done', turnId }
              : { type: 'error', turnId, message: result.error ?? 'the turn failed' },
          )
      })
      .catch((cause: unknown) => {
        useAgentStore.getState().ingest({ type: 'error', turnId, message: describe(cause) })
      })
  }, [])

  const cancel = useCallback((): void => {
    const turnId = useAgentStore.getState().activeTurnId
    if (turnId === null) return
    // Marked stopped here rather than on main's acknowledgement. The button has
    // to read as having done something, and main may already be past the point
    // where stopping is possible — in which case the turn is over either way.
    useAgentStore.getState().cancelTurn(turnId)
    void resolveAgentLoopBridge()?.cancel(turnId)
  }, [])

  return { busy: activeTurnId !== null, bridgeAttached, send, cancel }
}

function describe(cause: unknown): string {
  return cause instanceof Error && cause.message !== ''
    ? cause.message
    : 'the agent could not be reached'
}
