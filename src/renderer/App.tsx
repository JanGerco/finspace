import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX, RefObject } from 'react'
import { deserializeWorkspace, renameWorkspace, toSerializable } from '@shared/workspace'
import type { CommandContext, ToolFailure, Workspace } from '@shared/workspace'
import { AgentPanel } from './components/agent/AgentPanel'
import { useAgentLoop } from './components/agent/useAgentLoop'
import { CommandPalette } from './components/command/CommandPalette'
import { HotkeyHelp } from './components/command/HotkeyHelp'
import { useHotkeys } from './hooks/useHotkeys'
import { AddressForm } from './components/account/AddressForm'
import { HomeView } from './components/home/HomeView'
import { DeskSidebar } from './components/sidebar/DeskSidebar'
import type { RailAction, RailNavItem } from './components/sidebar/DeskSidebar'
import { WorkspaceGrid } from './components/workspace/WorkspaceGrid'
import { DeskBar } from './components/workspace/DeskBar'
import {
  WorkspaceTimeframePicker,
} from './components/workspace/ContextPickers'
import { useWorkspaceStore } from './stores/workspaceStore'
import { useAccountStore } from './stores/accountStore'
import { useAgentStore } from './stores/agentStore'
import { useMarketStore } from './stores/marketStore'
import { VenueOutageLine } from './components/market/VenueOutage'
import { formatAddress } from './lib/address'
import { deskNameFromChat, findShapingRequest, uniqueDeskName } from './lib/desk-name'
import { cn } from './lib/cn'

/**
 * The static chrome: top bar, the region the workspace grid mounts into, and
 * the rail reserved for the agent.
 *
 * This file deliberately contains NO workspace state, no grid, and no
 * financial window. Those belong to the workspace-protocol layer, and a
 * second layout system living here is exactly what the one action layer forbids. Everything
 * below is either chrome or a labelled hole for chrome to sit in.
 */

/** The rail is 360px because the agent is the primary control surface (it
 *  should be visually prominent), and narrower than ~340 turns
 *  its transcript into a column of two-word lines. */
const AGENT_RAIL_WIDTH = 360

/** Narrow on purpose. The rail is a way back to a desk you already built, not
 *  a place to work — every pixel it takes comes off the grid. 240px, up from
 *  220 when the flat list became a tree: a desk two folders deep starts 24px
 *  in, and the old width truncated its name where the old one fitted. */
const SAVED_RAIL_WIDTH = 240

/** Collapsed, the rail is a STRIP rather than nothing. 44px holds a 22px
 *  target with room either side of it to still drag the window by — and it
 *  keeps the app's mark, its navigation and the count on screen at a width
 *  that costs the grid almost nothing. */
const SAVED_RAIL_STRIP = 44

export default function App(): JSX.Element {
  // The address is APP state, not desk state. It was desk state once — held in
  // `workspace.context` — and that made the wallet a property of the layout:
  // every desk saved before it was pasted reopened with no account, and opening
  // one disconnected the account the user had just added. Main owns it now, and
  // this is the renderer's copy.
  const address = useAccountStore((st) => st.address)
  const setAddress = useAccountStore((st) => st.setAddress)
  const hydrateAccount = useAccountStore((st) => st.hydrate)

  // Once, on boot. The account outlives the window it was added in, so the top
  // bar has to ask main what it is rather than start from nothing.
  useEffect(() => {
    void hydrateAccount()
  }, [hydrateAccount])

  const saved = useSavedWorkspaces()

  // Which of the two surfaces the window is showing. A session starts on home
  // and the desk is entered from it — see components/home/HomeView.tsx for why
  // landing straight on an empty grid was the wrong first screen.
  //
  // SESSION state, and deliberately not persisted: coming back to home on the
  // next launch is what makes it a place to start rather than a screen you
  // learn to click past.
  const [view, setView] = useState<ShellView>('home')

  // The rail is the one piece of chrome that belongs to BOTH surfaces: the
  // desks you have built are as much a part of home as they are of the desk,
  // and a list that appears and disappears as you move between the two reads
  // as two different lists. It hides, because 220px is a lot to spend on a
  // list you are not using right now — and the control that brings it back
  // lives in the top bar rather than inside it, since a toggle that vanishes
  // with the thing it toggles is a trap.
  const [railOpen, setRailOpen] = useState(true)

  // And the same for the agent's rail, at the other edge. It is 360px — the
  // widest permanent thing in the window — and there are stretches of work
  // where the answer to "what do you want" is "nothing, let me watch the
  // tape": a chart is worth every pixel it can have, and mid-morning the
  // agent is not. So it closes too, by the same gesture, from the mirrored
  // position in the same bar.
  //
  // It is CHROME state, not conversation state. Nothing about the transcript
  // is affected by hiding the rail: the turn in flight keeps running in main
  // and its narration is all still there when the rail comes back, because
  // the store the panel reads lives outside the panel.
  const [agentOpen, setAgentOpen] = useState(true)

  /* ── The command layer ──────────────────────────────────────────────────
     Mounted here because this is where the three things it needs meet: the
     workspace, the view, and the agent rail's open/closed state. It reaches
     into no store of its own — `ctx` is handed down and `onDispatch` is a store
     action passed as a prop, which is what let the whole surface be built and
     tested before any of this existed.                                      */

  const [paletteOpen, setPaletteOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)

  const workspace = useWorkspaceStore((st) => st.workspace)
  const focusedWindowId = useWorkspaceStore((st) => st.focusedWindowId)
  const applyCommandCall = useWorkspaceStore((st) => st.applyCommandCall)

  // The focused window is beside the workspace, never inside it — see the
  // store. This is the one object that puts the two together.
  const ctx = useMemo<CommandContext>(
    () => ({ workspace, focusedWindowId }),
    [workspace, focusedWindowId],
  )

  // A third caller, after `AgentPanel` and `HomeView`. Each subscribes its own
  // listener to the same event stream and all of them feed the one store, so
  // this follows established practice rather than setting a precedent.
  const { send, cancel, busy } = useAgentLoop()

  /* `Ctrl+Enter` has to survive the rail being CLOSED, which is the whole
     reason this is a counter and not a call to `focus()`.

     The textarea does not exist while the rail is collapsed, so opening the
     rail and focusing in the same breath focuses a ref that is still null. The
     bump lands in an effect that runs after the render which mounted it. */
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const [focusComposerAt, setFocusComposerAt] = useState(0)

  const focusComposer = useCallback(() => {
    setAgentOpen(true)
    setFocusComposerAt((was) => was + 1)
  }, [])

  useEffect(() => {
    if (focusComposerAt === 0) return
    composerRef.current?.focus()
  }, [focusComposerAt])

  // Opening the rail first, always. The palette can be used with the agent
  // hidden, and an instruction whose answer is invisible reads as nothing
  // having happened at all.
  const sendToAgent = useCallback(
    (text: string) => {
      setAgentOpen(true)
      send(text)
    },
    [send],
  )

  const openPalette = useCallback(() => setPaletteOpen(true), [])
  const closePalette = useCallback(() => setPaletteOpen(false), [])
  const openHelp = useCallback(() => setHelpOpen(true), [])
  const closeHelp = useCallback(() => setHelpOpen(false), [])

  useHotkeys({
    ctx,
    paletteOpen,
    helpOpen,
    dispatch: applyCommandCall,
    onOpenPalette: openPalette,
    onClosePalette: closePalette,
    onOpenHelp: openHelp,
    onCloseHelp: closeHelp,
    onCancelTurn: cancel,
    onFocusComposer: focusComposer,
    // Home has no desk to command, and its own composer is the whole screen.
    enabled: view === 'desk',
  })

  const openSaved = useCallback(
    (id: string): void => {
      saved.open(id)
      setView('desk')
    },
    [saved],
  )

  return (
    <div className="flex h-full flex-col bg-[rgb(var(--bg))] text-[rgb(var(--fg))]">
      {/* The rail runs the FULL height of the window, beside the top bar
          rather than under it. The mark, the name and the navigation live in
          its header now: with those in a bar across the top, the window had
          two left-hand corners — one holding the identity, one holding the
          list — and the column that is always on screen had no identity at
          all.

          What stays in the top bar is what belongs to the DESK: what it is
          pointed at, whose account it is reading, and the agent's toggle. */}
      <div className="flex min-h-0 flex-1">
        <SavedWorkspacesRail
          saved={saved}
          onOpen={openSaved}
          view={view}
          onView={setView}
          collapsed={!railOpen}
          onCollapse={(next) => setRailOpen(!next)}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar
            view={view}
            agentOpen={agentOpen}
            onAgentOpen={setAgentOpen}
            address={address}
            onAddress={(next) => void setAddress(next)}
          />

          <div className="flex min-h-0 flex-1">
            {view === 'home' ? (
              <HomeView
                address={address}
                onAddress={(next) => void setAddress(next)}
                rows={saved.rows}
                loaded={saved.loaded}
                busyId={saved.busyId}
                error={saved.error}
                onOpenSaved={openSaved}
                onRemove={saved.remove}
                onRename={saved.rename}
                onEnterDesk={() => setView('desk')}
              />
            ) : (
              <>
                <WorkspaceSlot />
                {agentOpen ? (
                  <AgentRail onHide={() => setAgentOpen(false)} composerRef={composerRef} />
                ) : (
                  // A closed rail leaves a 22px strip where it was. The top bar
                  // has the toggle too, but a column that vanishes with no trace
                  // at the edge it vanished from is a column people conclude they
                  // broke — the strip is the receipt, and it is also the way back.
                  <button
                    type="button"
                    className="agent-tab"
                    aria-label="Show the agent"
                    title="Show the agent"
                    onClick={() => setAgentOpen(true)}
                    data-testid="agent-tab"
                  >
                    <span className="agent-tab-label" aria-hidden>
                      AGENT
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* One row above the status bar, and only when the venue is gone.

          It belongs HERE rather than in a window because it is a statement no
          window can make: a window sees one feed, and "every live feed on this
          desk is failing to reach the venue" is a fact about all of them. And it
          belongs here rather than in the top bar or a toast because the status
          bar directly below it is already where this app says where the numbers
          come from (DataSourceBadge) — the sentence "and they have stopped
          arriving" reads as the continuation of that line, in the same
          vocabulary, at the same edge. It sits one row UP rather than inside the
          22px strip because it carries a control, and the status bar holds no
          buttons.

          Outside the `view === 'desk'` branch on purpose: it is chrome, like the
          status bar, and a desk left open behind the home screen keeps its
          feeds. It renders null whenever there is no outage, so home costs
          nothing for it. */}
      {/* Chrome, at the root and outside the `view === 'desk'` branch, for the
          same reason the two lines below are: both portal to `document.body`
          and draw their own backdrop, so where they sit in the tree decides
          only what state they can see. */}
      <CommandPalette
        open={paletteOpen}
        onClose={closePalette}
        ctx={ctx}
        onDispatch={applyCommandCall}
        onAgent={sendToAgent}
        agentBusy={busy}
      />
      <HotkeyHelp open={helpOpen} onClose={closeHelp} />

      <VenueOutageLine />

      {/* Below the outage line and above the status bar, which is the order the
          two are true in: the venue being gone is a condition the desk is in,
          and a refusal is the desk answering something the user just did. */}
      <RefusalLine />

      <StatusBar address={address} savedCount={saved.loaded ? saved.rows.length : null} />
    </div>
  )
}

/** The two surfaces. There is no router and no third one: this is a desktop
 *  tool with a place to start and a place to work. */
type ShellView = 'home' | 'desk'

/* ── Saved workspaces ─────────────────────────────────────────────────────
   Saved desks, as a rail: the desks the user has built before, and a way back into
   one. Everything here goes through the same two seams the rest of the app
   uses — main's workspace store for the bytes, the reducer's own
   deserializer for the shape — so a saved file that no longer parses is
   reported rather than half-applied.                                        */

/** Derived from the bridge rather than imported from it: the renderer has no
 *  business reaching into src/preload for a type, and this way a change to
 *  what `list()` returns is a compile error here instead of a silent drift. */
type SavedRow = Awaited<ReturnType<Window['api']['workspaces']['list']>>[number]

interface SavedWorkspaces {
  rows: SavedRow[]
  /** False until the first listing lands — a rail that says "none saved"
   *  before it has looked is telling the user something untrue. */
  loaded: boolean
  error: string | null
  busyId: string | null
  /** The desk whose name the model is still writing. Presentation only — the
   *  row is saved and openable throughout. */
  titlingId: string | null
  /** Re-pull the listing. The sidebar owns the FOLDERS and calls this after
   *  anything that restamps a desk envelope in main — archiving a project
   *  stamps every desk beneath it, and a rail that redrew its folders and left
   *  the desks alone would show live desks inside an archived one. */
  refresh: () => Promise<void>
  open: (id: string) => void
  /** True while the desk on screen is one of these rows — the difference
   *  between "Save" writing back and "Save" creating something. */
  savedOpen: boolean
  /** Whether the desk on screen differs from what is on disk. False means
   *  there is genuinely nothing to write, and Save says so instead of
   *  rewriting the same bytes and stamping the row "now". */
  dirty: boolean
  /** True while a write is in flight. Both saves refuse to start a second one:
   *  a double-click used to land two presses before the first listing came
   *  back, and since neither could see the row the other was creating, both
   *  forked — two identical desks, both called "FinSpace". */
  saving: boolean
  /** Writes the desk on screen back to the row it came from. Falls through to
   *  `saveAsNew` when it did not come from one. */
  save: () => void
  /** Always a new row. This is what every save used to be. */
  saveAsNew: () => void
  /** Deletes saved desks. Takes a list because the wall deletes in bulk, and
   *  one delete is a list of one rather than a second path to the same file
   *  system call. */
  remove: (ids: readonly string[]) => Promise<void>
  /** Renames a saved desk in place — same id, same body, same file. */
  rename: (id: string, name: string) => Promise<void>
}

/** Whether `workspace` is exactly what `clean` recorded being written or read.
 *
 *  The stamp alone is not enough and the id alone is not either: a fork mints a
 *  new id at the same instant, and two different desks can carry the same
 *  `updatedAt` if nothing has touched either since. Both, or neither. */
function isClean(
  clean: { id: string; updatedAt: string } | null,
  workspace: { id: string; updatedAt: string },
): boolean {
  return clean !== null && clean.id === workspace.id && clean.updatedAt === workspace.updatedAt
}

/** The other half of the same question, named for the side callers act on. */
function isDirty(
  clean: { id: string; updatedAt: string } | null,
  workspace: { id: string; updatedAt: string },
): boolean {
  return !isClean(clean, workspace)
}

function useSavedWorkspaces(): SavedWorkspaces {
  const [rows, setRows] = useState<SavedRow[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [titlingId, setTitlingId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const replaceWorkspace = useWorkspaceStore((st) => st.replaceWorkspace)
  const adoptAddress = useAccountStore((st) => st.setAddress)
  const openWorkspaceId = useWorkspaceStore((st) => st.workspace.id)

  // Every mutating reducer action stamps `updatedAt` through one choke point
  // (`commit` in reducer.ts), so the pair below is a complete answer to "is the
  // desk on screen the one that is on disk" — no diffing a grid of windows.
  const openWorkspaceStamp = useWorkspaceStore((st) => st.workspace.updatedAt)

  // The desk as it was last WRITTEN or READ, whichever happened later. Null
  // until one of those happens, which is also the honest answer for a desk that
  // has never been saved: everything about it is unwritten.
  const cleanRef = useRef<{ id: string; updatedAt: string } | null>(null)

  // A ref rather than the `saving` state, because two clicks inside one frame
  // both read the state from the same render and both see `false`. The ref is
  // written synchronously in the handler, so the second press sees the first.
  const savingRef = useRef(false)

  // The listing, readable from a callback that outlives the render it was made
  // in — the title of a desk lands seconds after the save that asked for it,
  // and by then `rows` in that closure is whatever it was back then.
  const rowsRef = useRef<SavedRow[]>([])

  /** Records that `workspace` is now exactly what disk holds. Takes the
   *  workspace we actually wrote rather than reading the store, so a window
   *  moved during the round-trip stays dirty and stays savable. */
  const markClean = useCallback((workspace: { id: string; updatedAt: string }): void => {
    cleanRef.current = { id: workspace.id, updatedAt: workspace.updatedAt }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const api = window.api
    if (!api) {
      setLoaded(true)
      return
    }
    const listing = await api.workspaces.list()
    rowsRef.current = listing
    setRows(listing)
    setLoaded(true)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const open = useCallback(
    (id: string): void => {
      const api = window.api
      if (!api) return
      setBusyId(id)
      setError(null)
      void api.workspaces
        .load(id)
        .then((record) => {
          if (!record) {
            setError('that workspace is gone')
            void refresh()
            return
          }
          // The body is opaque to main by design, so this is the first place
          // it is checked — by the layer that owns the shape, not by a copy
          // of its rules living in the shell.
          const parsed = deserializeWorkspace(record.workspace)
          if (!parsed.ok) {
            setError(`${record.name} could not be read`)
            return
          }
          replaceWorkspace(parsed.workspace)
          // Straight off disk, so it IS disk: opening a desk and pressing Save
          // without touching it should have nothing to do.
          markClean(parsed.workspace)
          // Desks saved while the address lived in workspace context still
          // carry one. Adopt it rather than making the user paste it again —
          // but only when there is no account yet, because a desk from last
          // month must not overwrite the wallet they are watching right now.
          if (parsed.legacyAccountAddress && useAccountStore.getState().address === null) {
            void adoptAddress(parsed.legacyAccountAddress)
          }
          void api.workspaces.setLast(id)
        })
        .finally(() => setBusyId(null))
    },
    [adoptAddress, markClean, refresh, replaceWorkspace],
  )

  /**
   * Replaces a just-saved desk's name with one the model wrote.
   *
   * Everything about this is best-effort. It never reports an error, because
   * there is nothing wrong to report: the desk is saved, it has a readable
   * name, and this is the difference between "Show me BTC funding next to the
   * book" and "BTC Funding Watch".
   *
   * The SNAPSHOT is what gets rewritten — not whatever the desk has become
   * since. The user may have moved a window in the seconds this took, and a
   * save that quietly absorbed those changes would stop being a snapshot.
   */
  const retitle = useCallback(
    async (savedId: string, snapshot: Workspace, request: string): Promise<void> => {
      const api = window.api
      // The bridge is asked, not assumed: an older preload has no `title` on
      // it, and the rail has to keep working rather than throw.
      if (typeof api?.agent?.title !== 'function') return

      setTitlingId(savedId)
      try {
        const title = await api.agent.title({ instruction: request, workspace: snapshot })
        if (!title) return

        const name = uniqueDeskName(
          title,
          rowsRef.current.filter((row) => row.id !== savedId).map((row) => row.name),
        )
        // Through the reducer, so the body agrees with the envelope: a desk
        // whose file says one name and whose row says another reads as two
        // desks the moment it is opened.
        const renamed = renameWorkspace(snapshot, { name }, { createdBy: 'user' }).workspace
        const summary = await api.workspaces.save({
          id: savedId,
          name,
          workspace: toSerializable(renamed),
        })
        if (!summary) return

        // If that desk is still the one on screen, it wears the new name too —
        // the rail marks the active row by id, and a row that reads differently
        // from the desk it points at is a lie about which desk you are on.
        if (useWorkspaceStore.getState().workspace.id === savedId) {
          // Renaming stamps `updatedAt` like any other reducer action, so a
          // desk that was clean a line ago would come out of this looking
          // edited — Save lit up over a name the user did not type and a file
          // that already matches. It is only still clean if it was clean
          // BEFORE the rename; a window moved while the model was writing is
          // a real change and has to survive as one.
          const wasClean = isClean(cleanRef.current, useWorkspaceStore.getState().workspace)
          useWorkspaceStore.getState().renameWorkspace(name)
          if (wasClean) markClean(useWorkspaceStore.getState().workspace)
        }
        await refresh()
      } catch {
        // Best-effort to the very end. A bridge that REJECTS — an older main
        // with no such channel — must not surface as a failed save, because
        // the save already succeeded.
        return
      } finally {
        setTitlingId((current) => (current === savedId ? null : current))
      }
    },
    [markClean, refresh],
  )

  /**
   * A new row, every time.
   *
   * This is a SNAPSHOT: the desk on screen takes on a new identity first, so
   * the save writes a new file rather than over the one the last save made.
   * The fork goes through the store (and therefore the reducer) rather than
   * being assembled here — there is one place where a workspace changes shape,
   * and its id is part of that shape.
   */
  const saveAsNew = useCallback((): void => {
    const api = window.api
    if (!api) return
    // A press that lands while the last one is still writing is a double-click,
    // not a second desk. Both presses used to read a listing that did not have
    // the first save's row in it yet, so both took the "not saved yet" branch
    // and forked — two identical desks, and since they also read the same
    // listing to pick a name, two rows called "FinSpace".
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setError(null)

    // The desk was built by asking for it, so the request that built it names
    // it: "Show me BTC funding next to the book" tells the user what a row is,
    // where "FinSpace 4" tells them only how many times they pressed save.
    const workspaceName = useWorkspaceStore.getState().workspace.name
    const request = findShapingRequest(useAgentStore.getState().turns)
    const name = uniqueDeskName(
      deskNameFromChat(useAgentStore.getState().turns, workspaceName),
      rowsRef.current.map((row) => row.name),
    )
    const workspace = useWorkspaceStore.getState().forkWorkspace(name)

    void api.workspaces
      .save({ id: workspace.id, name: workspace.name, workspace: toSerializable(workspace) })
      .then(async (summary) => {
        if (!summary) {
          setError('could not save this desk')
          return
        }
        markClean(workspace)
        void api.workspaces.setLast(summary.id)
        await refresh()
        // The desk is saved and named BEFORE the model is asked anything. What
        // follows is an improvement on a name the user can already read, so it
        // runs after the click has settled and is allowed to come to nothing.
        if (request) await retitle(summary.id, workspace, request)
      })
      // The lock outlives the write itself, all the way to the refreshed
      // listing: releasing it any earlier hands the next press the same stale
      // rows that caused the fork.
      .finally(() => {
        savingRef.current = false
        setSaving(false)
      })
  }, [markClean, refresh, retitle])

  const savedOpen = rows.some((row) => row.id === openWorkspaceId)

  /**
   * Writes the desk on screen back to the row it came from.
   *
   * Every save used to fork, and that is what filled the wall: build, save,
   * move one window, save again, and there were two desks called almost the
   * same thing. A desk you OPENED and then saved is the same desk, so it keeps
   * its id, its name and its file — and a desk that came from nowhere still
   * has to be created, which is `saveAsNew` and says so on the button.
   *
   * No retitling here, deliberately. The model's name belongs to the moment a
   * desk is created; rewriting it on every subsequent save would overwrite the
   * name the user typed themselves.
   */
  const save = useCallback((): void => {
    const api = window.api
    if (!api) return

    const workspace = useWorkspaceStore.getState().workspace

    // Delegation happens BEFORE the lock is taken, so `saveAsNew` can take it
    // itself — one owner per write, whichever branch we end up in.
    const row = rowsRef.current.find((candidate) => candidate.id === workspace.id)
    if (!row) {
      saveAsNew()
      return
    }

    if (savingRef.current) return
    // Nothing to write. Not a no-op we can afford to perform anyway: main
    // rewrites the file and stamps a fresh `updatedAt`, so an unchanged desk
    // jumps to the top of "Last saved" and reads as "now" — the wall says
    // something happened to a desk nobody touched.
    if (!isDirty(cleanRef.current, workspace)) return

    savingRef.current = true
    setSaving(true)
    setError(null)
    setBusyId(row.id)
    void api.workspaces
      .save({ id: workspace.id, name: row.name, workspace: toSerializable(workspace) })
      .then(async (summary) => {
        if (!summary) {
          setError('could not save this desk')
          return
        }
        markClean(workspace)
        void api.workspaces.setLast(summary.id)
        await refresh()
      })
      .finally(() => {
        savingRef.current = false
        setSaving(false)
        setBusyId((current) => (current === row.id ? null : current))
      })
  }, [markClean, refresh, saveAsNew])

  /**
   * Deletes saved desks.
   *
   * The desk on screen is not touched even when it is one of them: what is
   * deleted is the SAVED copy, and taking somebody's working desk apart
   * because they tidied the wall would be the worst possible reading of a
   * delete. It stops being in the list; it stays on the screen.
   */
  const remove = useCallback(
    async (ids: readonly string[]): Promise<void> => {
      const api = window.api
      if (!api || ids.length === 0) return
      setError(null)

      const results = await Promise.all(ids.map((id) => api.workspaces.delete(id)))
      const failed = results.filter((ok) => !ok).length
      if (failed > 0) {
        setError(failed === ids.length ? 'could not delete that' : `${failed} could not be deleted`)
      }

      // The pointer to "the desk open at last quit" must not outlive the file
      // it points at, or the next boot resolves it to nothing.
      const last = await api.workspaces.getLast()
      if (last !== null && ids.includes(last)) void api.workspaces.setLast(null)

      await refresh()
    },
    [refresh],
  )

  /**
   * Renames a saved desk.
   *
   * The BODY is rewritten too, through the reducer — a desk whose file says one
   * name and whose row says another reads as two desks the moment it is
   * opened. Same id, so this overwrites one file rather than adding a row.
   */
  const rename = useCallback(
    async (id: string, next: string): Promise<void> => {
      const api = window.api
      if (!api) return
      const name = next.trim()
      if (name === '') return

      setError(null)
      setBusyId(id)
      try {
        const record = await api.workspaces.load(id)
        if (!record) {
          setError('that workspace is gone')
          await refresh()
          return
        }
        const parsed = deserializeWorkspace(record.workspace)
        if (!parsed.ok) {
          setError(`${record.name} could not be read`)
          return
        }

        const unique = uniqueDeskName(
          name,
          rowsRef.current.filter((row) => row.id !== id).map((row) => row.name),
        )
        const renamed = renameWorkspace(parsed.workspace, { name: unique }, { createdBy: 'user' })
          .workspace
        const summary = await api.workspaces.save({
          id,
          name: unique,
          workspace: toSerializable(renamed),
        })
        if (!summary) {
          setError('could not rename that desk')
          return
        }
        if (useWorkspaceStore.getState().workspace.id === id) {
          // Same reasoning as `retitle`: the rename stamps the desk, and a desk
          // that already matched disk still matches it — the new name is the
          // one we just wrote there.
          const wasClean = isClean(cleanRef.current, useWorkspaceStore.getState().workspace)
          useWorkspaceStore.getState().renameWorkspace(unique)
          if (wasClean) markClean(useWorkspaceStore.getState().workspace)
        }
        await refresh()
      } finally {
        setBusyId((current) => (current === id ? null : current))
      }
    },
    [markClean, refresh],
  )

  return {
    rows,
    loaded,
    error,
    busyId,
    titlingId,
    refresh,
    open,
    savedOpen,
    // A desk that has never been saved is dirty by definition — `cleanRef` is
    // null and there is a file to create.
    dirty: isDirty(cleanRef.current, { id: openWorkspaceId, updatedAt: openWorkspaceStamp }),
    saving,
    save,
    saveAsNew,
    remove,
    rename,
  }
}

/**
 * The library rail, as the shell mounts it.
 *
 * Everything the rail DOES lives in components/sidebar — the folders, the
 * search, the archive, the drag. What is left here is the seam: the desk
 * listing this file already owned, the two places the shell can be, and the
 * verbs that need a desk on screen.
 *
 * The saves are declared rather than drawn. The rail renders them as rows when
 * it is a column and as icons when it is a strip, from this one list, so the
 * two states cannot end up offering different things.
 */
function SavedWorkspacesRail({
  saved,
  onOpen,
  view,
  onView,
  collapsed,
  onCollapse,
}: {
  saved: SavedWorkspaces
  /** Opening goes through the shell rather than through `saved.open`, so that
   *  a row and a home card cannot end up meaning different things. */
  onOpen: (id: string) => void
  view: ShellView
  onView: (view: ShellView) => void
  collapsed: boolean
  onCollapse: (collapsed: boolean) => void
}): JSX.Element {
  const nav: RailNavItem[] = [
    {
      id: 'home',
      label: 'Home',
      icon: <HomeIcon />,
      active: view === 'home',
      onSelect: () => onView('home'),
    },
    {
      id: 'desk',
      label: 'Desk',
      icon: <DeskIcon />,
      active: view === 'desk',
      onSelect: () => onView('desk'),
    },
  ]

  /* Two saves, because they are two different acts.

     Writing a desk back is the ordinary one and keeps the primary position;
     forking it into a new row is the deliberate one and says so. Before this
     there was only the fork, which is why a library fills up with a desk saved
     four times under four names.

     The desk surface ONLY. Both of them mean "this desk", and on home there is
     no this desk: the store is still holding the starter desk it was built
     with, so a press there wrote a chart/tape/stats desk the user never made
     and could not see — one row per press, FinSpace 2, 3, 4. */
  const actions: RailAction[] =
    view !== 'desk'
      ? []
      : [
          {
            id: 'save',
            // Disabled when there is nothing to write. The button used to take
            // the press either way, rewrite an identical file, and stamp the
            // row "now" — so a desk nobody had touched kept climbing back to
            // the top of "Last saved". Saying "saved" is the truthful state,
            // and more useful than a button that always looks like work to do.
            label: saved.dirty ? 'Save' : 'Saved',
            title: !saved.dirty
              ? 'No changes since the last save'
              : saved.savedOpen
                ? 'Write this desk back to its saved copy'
                : 'This desk is not saved yet — this creates it',
            icon: <SaveIcon />,
            onSelect: saved.save,
            disabled: saved.saving || !saved.dirty,
            primary: saved.dirty,
          },
          {
            id: 'save-as-new',
            // Not gated on `dirty`. This one is "give me a copy to work from",
            // and branching off a desk exactly as it stands is a real thing to
            // want — unlike Save, it is never a press that meant nothing.
            label: 'Save as new',
            title: 'Save this desk as a new one, keeping the old copy as it was',
            icon: <SaveAsNewIcon />,
            onSelect: saved.saveAsNew,
            disabled: saved.saving,
          },
        ]

  return (
    <DeskSidebar
      saved={saved}
      onOpen={onOpen}
      width={SAVED_RAIL_WIDTH}
      stripWidth={SAVED_RAIL_STRIP}
      collapsed={collapsed}
      onCollapse={onCollapse}
      nav={nav}
      actions={actions}
    />
  )
}

/* ── The shell's own marks ─────────────────────────────────────────────────
   Drawn rather than typeset, for the reason the rail's caret is: a character
   the fallback font does not carry renders as an empty box, and these sit on
   the controls that have no label at all when the rail is a strip.         */

function HomeIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" fill="none" aria-hidden focusable="false">
      <path
        d="M2 6.2 7 2l5 4.2V12a.8.8 0 0 1-.8.8H2.8A.8.8 0 0 1 2 12z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function DeskIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" fill="none" aria-hidden focusable="false">
      {/* The grid, which is what a desk is. */}
      <rect x="1.6" y="2.2" width="10.8" height="9.6" rx="1" stroke="currentColor" strokeWidth="1.2" />
      <path d="M6.4 2.2v9.6M6.4 7h6" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}

function SaveIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" fill="none" aria-hidden focusable="false">
      <path
        d="M2.5 2.5h7.2L11.5 4.3v7.2a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8V3.3a.8.8 0 0 1 .8-.8z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d="M4.8 2.5v3h4.4v-3M4.8 12.3V8.8h4.4v3.5" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  )
}

function SaveAsNewIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" fill="none" aria-hidden focusable="false">
      {/* The same body, plus the mark that makes another one. */}
      <path
        d="M2.5 2.5h6L10 4v3.4M2.5 2.5v9a.8.8 0 0 0 .8.8h3.6"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d="M10.5 8v4.2M8.4 10.1h4.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

/* ── Top bar ───────────────────────────────────────────────────────────────
   36px, and the window's drag handle. It carries identity on the left, what
   the desk is currently pointed at in the middle, and the one account
   affordance on the right — nothing else earns a permanent seat here.       */

function TopBar({
  view,
  agentOpen,
  onAgentOpen,
  address,
  onAddress,
}: {
  view: ShellView
  agentOpen: boolean
  onAgentOpen: (open: boolean) => void
  address: string | null
  onAddress: (a: string | null) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => setOpen(false), [])

  return (
    <header
      className="drag-region titlebar-insets relative flex h-9 shrink-0 items-center gap-3 border-b border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))]"
      data-testid="top-bar"
    >
      {/* The identity, the library toggle and the way between the two
          surfaces used to start here. They are the RAIL's header now — see
          the shell above. What is left is the desk's own row: what it is
          pointed at, whose account, and the agent. */}
      {/* Active context, read straight off the workspace. This is the value
          every window bound to 'workspace' resolves through, so the chip and
          the desk cannot disagree. It is the DESK's, so home does not carry
          it: there is nothing on screen there for it to describe. */}
      {view === 'desk' ? <ActiveContextChip /> : null}

      <div className="flex-1" />

      {/* The agent rail's toggle, at the end of the bar the rail is at. Its
          twin for the library is at the other end, and the pairing is the
          whole point: one gesture, mirrored, for the two columns that flank
          the grid. Desk only, because the rail is. */}
      {view === 'desk' ? (
        <button
          type="button"
          className="rail-toggle"
          aria-pressed={agentOpen}
          aria-label={agentOpen ? 'Hide the agent' : 'Show the agent'}
          title={agentOpen ? 'Hide the agent rail — full width for the desk' : 'Show the agent rail'}
          onClick={() => onAgentOpen(!agentOpen)}
          data-testid="agent-rail-toggle"
        >
          <span className="rail-toggle-mark" data-open={agentOpen} data-side="right" aria-hidden />
        </button>
      ) : null}

      {/* The account is the DESK's corner affordance. Home asks for it in the
          page, in the open, where a first-time user is already looking — and
          two fields with the same label on one screen is one field too many,
          for a screen reader and for a person. */}
      {view === 'desk' ? (
        <>
          {address ? (
            <span className="chip" title={address} data-testid="account-chip">
              <span className="dot dot-ok" aria-hidden />
              <span>{formatAddress(address)}</span>
            </span>
          ) : null}

          <button
            ref={anchorRef}
            type="button"
            className={cn('btn', !address && 'btn-accent')}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            data-testid="add-account-button"
          >
            {address ? 'Change account' : 'Add Hyperliquid account'}
          </button>

          {open ? (
            <AccountPopover
              anchorRef={anchorRef}
              onClose={close}
              onSubmit={(a) => {
                onAddress(a)
                setOpen(false)
              }}
            />
          ) : null}
        </>
      ) : null}
    </header>
  )
}

/** `root.contains(node)`, taken off the prototype.
 *
 *  A form element's own `contains` is a DIFFERENT function under happy-dom —
 *  the named-control proxy shadows it — and it answers false even for the
 *  form itself. Going through the prototype gets the real answer everywhere,
 *  which matters here because whatever element this ref lands on decides
 *  whether a click counts as being inside the panel. */
function holds(root: Element | null, node: Node): boolean {
  return root !== null && Node.prototype.contains.call(root, node)
}

/**
 * Adding an account, in one panel: paste a public address, nothing else. The copy says what
 * we will never ask for, because "add account" in crypto usually means a seed
 * phrase prompt and the user has no reason to assume otherwise yet.
 *
 * The field itself is `AddressForm`, shared with home — two surfaces asking
 * for an address must not hold two ideas about what a valid one is.
 */
function AccountPopover({
  anchorRef,
  onClose,
  onSubmit,
}: {
  anchorRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
  onSubmit: (address: string) => void
}): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null)

  /* Dismissal belongs to the document, not to the panel. On the form alone,
     escape only worked while focus was still inside it — one click on a price
     table and the panel was stranded, with no key and no click that would
     shut it. The anchor is excluded from the outside-click because its own
     onClick already toggles: closing here too would let the same press
     reopen what it just dismissed. */
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') onClose()
    }
    function onMouseDown(e: MouseEvent): void {
      const target = e.target as Node | null
      if (!target) return
      if (holds(panelRef.current, target)) return
      if (holds(anchorRef.current, target)) return
      onClose()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onMouseDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onMouseDown)
    }
  }, [anchorRef, onClose])

  return (
    <div
      ref={panelRef}
      className="panel absolute right-3 top-[calc(100%+6px)] z-10 w-[420px] p-3"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="t-label">Add Hyperliquid account</div>
        {/* The visible half of the same promise the hint makes: a way out
            that needs no keyboard and no guessing. */}
        <button
          type="button"
          className="win-close"
          onClick={onClose}
          aria-label="Dismiss"
          data-testid="account-popover-close"
        >
          &times;
        </button>
      </div>

      <p className="t-body m-0 mb-3 text-[rgb(var(--fg-muted))]">
        Paste a public Hyperliquid address — FinSpace reads it and nothing else. No keys, no seed
        phrase, no signatures, no trading permission
      </p>

      <AddressForm
        autoFocus
        onSubmit={onSubmit}
        hint={<span className="t-hint">(esc, or click anywhere else, to dismiss)</span>}
        testId="account-popover"
      />
    </div>
  )
}

/* ── Workspace region ─────────────────────────────────────────────────────
   The grid mounts into this element. It is a hole on purpose: the workspace
   layer owns what fills it, and a placeholder grid built here would have to
   be deleted rather than replaced.                                         */

function WorkspaceSlot(): JSX.Element {
  const windowCount = useWorkspaceStore((st) => st.workspace.windows.length)

  return (
    <main className="flex min-w-0 flex-1 flex-col p-2" data-testid="workspace-region">
      {/* Above the grid in both states, and deliberately so: the desk you
          cannot build by hand is emptiest exactly when it is empty. */}
      <DeskBar />

      <div className="min-h-0 flex-1">
        {/* The empty state is a real state, not a loading one: a desk with no
            windows is what a new user sees, and it has to say what to do
            about it — now including the half that does not involve asking. */}
        {windowCount === 0 ? (
          <div className="slot flex h-full flex-col items-center justify-center gap-2">
            <div className="t-label">Empty desk</div>
            <p className="t-body m-0 max-w-[420px] text-center text-[rgb(var(--fg-muted))]">
              Tell the agent what you are trading and it will build the windows
            </p>
            <span className="t-hint">
              (try &ldquo;build me a BTC perpetuals workspace&rdquo; — or add one yourself, above)
            </span>
          </div>
        ) : (
          <WorkspaceGrid />
        )}
      </div>
    </main>
  )
}

/* ── Agent rail ───────────────────────────────────────────────────────────
   The shell owns the rail's WIDTH and nothing else about it. Everything inside
   — transcript, action log, composer — is the agent panel's, so this
   stays a hole with a known size rather than a second place agent state can
   live.                                                                      */

function AgentRail({
  onHide,
  composerRef,
}: {
  onHide: () => void
  composerRef?: RefObject<HTMLTextAreaElement | null>
}): JSX.Element {
  return (
    <aside
      className="flex shrink-0 flex-col border-l border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))]"
      style={{ width: AGENT_RAIL_WIDTH }}
      data-testid="agent-rail"
    >
      <AgentPanel onHide={onHide} composerRef={composerRef} />
    </aside>
  )
}

/**
 * The workspace context, live — and settable.
 *
 * The timeframe is a picker; the venue is a fact. Which of the two is a control
 * is therefore also the honest statement of what this build can do: Hyperliquid
 * is the only venue, so offering to change it would be a menu with one entry
 * and a promise behind it.
 *
 * The symbol is not here. It used to be, as a second chip beside the timeframe,
 * and the desk bar below states the same value as a flat row you can click — so
 * the desk had two places to look for what it was pointed at, and the same
 * `setWorkspaceContext` call behind both. The row won: it shows every asset
 * without a click, and the one in force is readable from across the desk.
 */
function ActiveContextChip(): JSX.Element {
  const venue = useWorkspaceStore((st) => st.workspace.context.venue)

  return (
    <span className="chip chip-picks" data-testid="active-context">
      <WorkspaceTimeframePicker />
      <span className="text-[rgb(var(--border-strong))]">/</span>
      <span>{venue.toUpperCase()}</span>
    </span>
  )
}

/**
 * Where the numbers come from, stated permanently.
 *
 * This is the one place the fixture venue is visible, and it is not optional
 * chrome: a synthetic price that looks like a real one is the single most
 * harmful thing this app could put on screen. Amber, not neutral — it should
 * read as a condition, not as a setting.
 */
function DataSourceBadge(): JSX.Element {
  const source = useMarketStore((st) => st.source)

  if (source === null) return <span className="t-hint">data —</span>
  if (source === 'live') {
    return (
      <>
        <span className="dot dot-ok" aria-hidden />
        <span className="t-hint">hyperliquid live</span>
      </>
    )
  }
  // The dot is the half of this that reads at a glance. Every other status-bar
  // item is grey text; an amber light in a row of grey is what makes the badge
  // findable without reading the strip, which is the whole job it has.
  return (
    <>
      <span className="dot dot-warn" aria-hidden />
      <span
        className="t-hint text-[rgb(var(--warn))]"
        title="Synthetic prices from the fixture venue. Nothing on this desk is real."
      >
        fixture data
      </span>
    </>
  )
}

/* ── A refused action ─────────────────────────────────────────────────────
   KNOWN-ISSUES 6: `lastResult` had no reader, so a manual mutation the reducer
   refused failed in silence — nothing drawn, nothing said. The case that forced
   it: the title contract refuses a binding change that would falsify a window's
   header, so the symbol picker on a window titled "BTC Funding" did nothing at
   all when you released it back to the desk. The refusal is correct; the
   silence was the defect.

   It matters more now than it did last week, because the window header grew a
   third chip (WindowFrame) through which a hand can submit a config the reducer
   will refuse.

   Two rules, and they are the whole design.

   SUCCESS IS SILENT. A desk that announces every accepted action is noise, and
   the desk itself is already the receipt — the window moved, the flash fired.

   THE MESSAGE IS THE REDUCER'S OWN. `WorkspaceError` names the offending word,
   the offending key and the window it belongs to, and that specificity is the
   entire value of surfacing it. "That did not work" would have been cheaper and
   worth nothing.

   Shape borrowed wholesale from VenueOutageLine one row up — same strip, same
   dot, same separators — because it is the same kind of object said in the same
   place. The difference is `role="alert"` against its `role="status"`: an
   outage is a standing condition, true until it is not; this is one event,
   announced once, and gone.                                                 */

/** How long a refusal stands. Long enough to read a sentence, short enough that
 *  it is gone before the next action rather than commenting on it. */
export const REFUSAL_MS = 7000

/**
 * The line's parts, pulled out of the DOM so a test can read them directly and
 * so the truncation below cannot quietly eat the half that carries the detail.
 */
export function refusalWords(failure: ToolFailure): {
  code: string
  message: string
  detail: string | null
} {
  const issue = failure.issues?.[0]
  return {
    // Lower-cased and de-underscored: the status bar's vocabulary is prose at
    // 10px, and INVALID_CONFIG in a row of it reads as a stack trace.
    code: failure.error.toLowerCase().replace(/_/g, ' '),
    message: failure.message,
    // The reducer's message for a bad config names the TYPE ("not valid for a
    // trades window"); the zod issue names the field and the bound it broke.
    // Both, or the user is told they are wrong without being told where.
    detail: issue === undefined ? null : issue.path + ': ' + issue.message,
  }
}

function RefusalLine(): JSX.Element | null {
  const lastResult = useWorkspaceStore((st) => st.lastResult)
  const [shown, setShown] = useState<ToolFailure | null>(null)

  useEffect(() => {
    // Null is NOT "the last thing succeeded". `replaceWorkspace` clears the
    // field on every agent event, and an agent turn arriving must not wipe the
    // sentence explaining why the user's own click did nothing.
    if (lastResult === null) return
    if (lastResult.ok) {
      // An accepted action is itself the answer to the refused one before it.
      setShown(null)
      return
    }
    setShown(lastResult)
    const timer = setTimeout(() => setShown(null), REFUSAL_MS)
    return () => clearTimeout(timer)
  }, [lastResult])

  if (shown === null) return null
  const words = refusalWords(shown)
  const full = words.detail === null ? words.message : words.message + ' (' + words.detail + ')'

  return (
    <div
      className="flex h-[26px] shrink-0 items-center gap-2 border-t border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] px-3"
      data-testid="refusal-line"
      role="alert"
    >
      <span className="dot dot-alert" aria-hidden />
      <span className="t-hint shrink-0 text-[rgb(var(--alert))]" data-testid="refusal-code">
        {words.code}
      </span>
      <span className="shrink-0 text-[rgb(var(--border-strong))]" aria-hidden>
        |
      </span>
      {/* Truncated, with the whole thing on the title: the title contract's
          message is a paragraph, and it is a paragraph because it says what to
          do instead. Cutting it off in the strip is fine; losing it is not. */}
      <span className="t-hint truncate" title={full} data-testid="refusal-message">
        {words.message}
      </span>
      {words.detail === null ? null : (
        <>
          <span className="shrink-0 text-[rgb(var(--border-strong))]" aria-hidden>
            |
          </span>
          <span className="t-hint shrink-0" data-testid="refusal-detail">
            {words.detail}
          </span>
        </>
      )}
    </div>
  )
}

/* ── Status bar ───────────────────────────────────────────────────────────
   22px. Venue state on the left, workspace facts on the right, mono
   throughout — the bottom edge of a terminal, not a toolbar.               */

function StatusBar({
  address,
  savedCount,
}: {
  address: string | null
  savedCount: number | null
}): JSX.Element {
  return (
    <footer
      className="flex h-[22px] shrink-0 items-center gap-2 border-t border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] px-3"
      data-testid="status-bar"
    >
      <span className={cn('dot', address ? 'dot-ok' : '')} aria-hidden />
      <span className="t-hint">{address ? 'account added' : 'no account'}</span>

      <span className="text-[rgb(var(--border-strong))]" aria-hidden>
        |
      </span>
      <DataSourceBadge />

      <div className="flex-1" />

      <span className="t-hint">
        {savedCount === null ? 'workspaces —' : `workspaces ${savedCount}`}
      </span>
      <span className="text-[rgb(var(--border-strong))]" aria-hidden>
        |
      </span>
      <span className="t-hint">dark only</span>
    </footer>
  )
}
