// The workspace store — the "one action layer", made literal.
//
// There is exactly one way workspace state changes in this app: a pure reducer
// from `@shared/workspace`. This store owns the CURRENT workspace and nothing
// else; it holds no layout logic, no geometry, no validation of its own.
//
// A human dragging a window and the agent calling `move_window` run the same
// reducer function with the same arguments. That is not a convention we
// maintain by discipline — every mutator here is a thin wrapper, so there is
// nowhere else for a second layout system to grow.
//
// The only difference between the two callers is attribution: the UI passes
// `createdBy: 'user'`, the agent path forces `'agent'`.
//
// They do NOT arrive at the same door, and reading this file as if they did
// costs an hour. A human lands in `dispatch` below. A LIVE agent turn does not
// reach `dispatch` at all: the loop runs in main, applies each call there, and
// ships the whole desk back per call — which arrives at `replaceWorkspace`.
// `applyAgentCall` is the store's agent entry point and it is exercised only by
// tests. Anything that is supposed to happen when the agent changes the desk
// has to happen in `replaceWorkspace`, and the create/move flash is the case that proves
// it: it was written there and never once ran.

import { create } from 'zustand'
import {
  applyToolCall,
  createDefaultWorkspace,
  configureWindow as configureWindowFn,
  createWindow as createWindowFn,
  arrangeWorkspace as arrangeWorkspaceFn,
  forkWorkspace as forkWorkspaceFn,
  moveWindow as moveWindowFn,
  removeWindow as removeWindowFn,
  renameWorkspace as renameWorkspaceFn,
  resizeSeam as resizeSeamFn,
  resizeWindow as resizeWindowFn,
  setWindowContextBinding as setWindowContextBindingFn,
  setWorkspaceContext as setWorkspaceContextFn,
  insertWindowBeside as insertWindowBesideFn,
  swapWindows as swapWindowsFn,
  tileWorkspace as tileWorkspaceFn,
} from '@shared/workspace'
import type {
  ConfigureWindowArgs,
  CreateWindowInput,
  FinancialWindow,
  LayoutTemplate,
  ResizeSeamArgs,
  SetWindowContextBindingArgs,
  InsertWindowBesideArgs,
  SwapWindowsArgs,
  SetWorkspaceContextArgs,
  ReducerOrigin,
  ToolCall,
  ToolOutcome,
  ToolResult,
  Workspace,
} from '@shared/workspace'

/** How long a touched window keeps its highlight (agent actions must be
 *  perceptible). Long enough to notice across a multi-window rearrangement,
 *  short enough that it is gone before the user acts again. Must stay equal to
 *  the `win-flash` keyframe duration in index.css: the store decides when the
 *  border stops being amber and the animation has to end at the same instant. */
export const HIGHLIGHT_MS = 1400

/**
 * Shallow equality over a flat record of scalars — which is exactly what a
 * window's `config` and `contextBinding` are (see `schemas.ts`: every field of
 * every one of the six configs is a string, a number or a boolean).
 */
function sameFlatRecord(a: object, b: object): boolean {
  const right = new Map(Object.entries(b))
  const left = Object.entries(a)
  return (
    left.length === right.size &&
    left.every(([key, value]) => right.has(key) && Object.is(right.get(key), value))
  )
}

/**
 * Whether a window is showing something DIFFERENT than it was — its asset, its
 * configuration, its title, its kind.
 *
 * Deliberately blind to `position`. Geometry is already carried by the grid's
 * 200ms transform easing, which is how a moved/resized window
 * subtly animates, and needs no help from a border. Keying the flash on
 * position instead would light the WHOLE DESK on `arrange_workspace` and on
 * every re-tile, which is the "dramatic animation" the design rules out —
 * and it would say "six things changed" when the honest answer is "everything
 * moved one column".
 */
function showsSomethingElse(before: FinancialWindow, after: FinancialWindow): boolean {
  return (
    before.type !== after.type ||
    before.title !== after.title ||
    !sameFlatRecord(before.contextBinding, after.contextBinding) ||
    !sameFlatRecord(before.config, after.config)
  )
}

/** What a caller of `applyAgentCall` may say about itself. */
export interface ToolCallOptions {
  /** Whose hand this is, for the reducer's attribution and for whether a no-op
   *  is silent, refused in the user's words, or refused in the model's. */
  origin?: ReducerOrigin
  /** Re-tile the desk the call produced, the way the toolbar's `+` does. */
  fill?: boolean
}

interface WorkspaceStore {
  workspace: Workspace

  /**
   * The window the keyboard acts on.
   *
   * VIEW state, and that is the whole contract: it is not persisted, it never
   * enters the reducer, and it is not part of a `Workspace`. A saved desk that
   * carried a cursor would restore someone else's selection, so `CommandContext`
   * takes it as a separate field beside the workspace rather than reading it off
   * one.
   *
   * It always names a window that exists. `dispatch` and `replaceWorkspace` both
   * clear it when the window it points at is gone — a stale id makes `P` a
   * silent no-op, which reads as the key being broken.
   */
  focusedWindowId: string | null
  focusWindow: (windowId: string | null) => void

  /** The tiling the user last asked for, and the one a manual add or close
   *  re-fills the desk with. SESSION state, deliberately: it describes how this
   *  person likes to work, not what this desk is, so it does not belong in a
   *  saved workspace and the agent has no business reading it. */
  layoutTemplate: LayoutTemplate

  /** Outcome of the most recent mutation. The agent rail reads `summary` to
   *  narrate what happened; a failure is surfaced rather than swallowed. */
  lastResult: ToolResult | null

  /** Windows currently flashing, each on its OWN clock — see `beginFlash`.
   *  Presentation only — never read it to decide behaviour. */
  highlighted: string[]

  // ── Human-initiated (the UI calls these) ────────────────────────────────
  moveWindow: (windowId: string, x: number, y: number) => void
  resizeWindow: (windowId: string, w: number, h: number) => void
  /** Move the boundary between two groups of windows. Called repeatedly while
   *  a seam is dragged, so it deliberately does NOT flash the windows it
   *  touches — a highlight restarting on every step of a drag is noise. */
  resizeSeam: (args: ResizeSeamArgs) => void
  removeWindow: (windowId: string) => void
  configureWindow: (windowId: string, config: ConfigureWindowArgs['config']) => void
  createWindow: (input: CreateWindowInput) => void
  /** Exchange two windows' slots — where a window dropped on the MIDDLE of
   *  another one lands. A tiled desk survives it, which a free drop
   *  cannot promise. */
  swapWindows: (args: SwapWindowsArgs) => void
  /** Split a window's slot and stand another one in half of it — where a
   *  window dropped on the EDGE of another one lands. The way to put a
   *  window between two others without retiling the desk. */
  insertWindowBeside: (args: InsertWindowBesideArgs) => void
  /** Retile the whole desk. Also sets the template every later manual add or
   *  close re-fills with. */
  tile: (template: LayoutTemplate) => void
  setWorkspaceContext: (args: SetWorkspaceContextArgs) => void
  setWindowContextBinding: (args: SetWindowContextBindingArgs) => void
  renameWorkspace: (name: string) => void
  arrange: () => void

  // ── Tool calls ─────────────────────────────────────────────────────────
  /**
   * The tool-call entry point. Returns the structured result so the caller can
   * hand a failure straight back to the model to correct itself — or, for
   * a command, put it on the palette.
   *
   * Both options default OFF, so the agent path is exactly what it was before
   * the command layer existed: origin `'agent'`, and no retile.
   */
  applyAgentCall: (call: ToolCall, options?: ToolCallOptions) => ToolResult

  /**
   * The command layer's entry point — `Ctrl+K` and the direct hotkeys.
   *
   * Two things separate it from the agent's, and it is a WRAPPER rather than a
   * second path so that neither can drift: it goes through `applyAgentCall`,
   * which is the one place a `ToolCall` becomes state.
   *
   *   **Origin `'command'`.** A typed command that changes nothing must say so,
   *   in the user's words rather than the model's, and a window it creates was
   *   added by hand. See `ReducerOrigin`.
   *
   *   **It re-tiles what the hand's own controls re-tile.** Someone typing
   *   `chart eth` expects what the toolbar's `+` gives them — a desk that still
   *   fills the screen, not a new window beside a hole. But only for the calls
   *   that CHANGE WHAT IS ON THE DESK; see `FILLED_BY_HAND`.
   *
   *   `applyAgentCall` never does either: an agent turn arranges its own desk
   *   and explains it, and retiling behind it would overwrite the layout it
   *   just described.
   */
  applyCommandCall: (call: ToolCall) => ToolResult

  // ── Whole-workspace replacement (load / restore) ────────────────────────
  replaceWorkspace: (workspace: Workspace) => void

  /** Re-identifies the desk on screen as a NEW desk — same windows, same
   *  context, fresh id and timestamps — and returns it.
   *
   *  This is the save path. "Save desk" is a snapshot, not an autosave
   *  slot: forking here is what stops the second save from writing over the
   *  file the first one made. Nothing visible changes, so `lastResult` and the
   *  highlight are deliberately left alone. */
  forkWorkspace: (name?: string) => Workspace
}

/**
 * One expiry timer per flashing window, keyed by window id.
 *
 * This map replaced one shared timer, which was the defect: that made the
 * highlight a property of the LAST call rather than of the last 1400ms, so
 * any second mutation inside the window — two windows added by hand in quick
 * succession, or the string of tool calls one agent turn makes — cut the first
 * flash short and erased its windows from the set. A flash is per window
 * because the thing it is reporting is per window.
 */
const highlightTimers = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * The calls a palette command re-tiles after — exactly the ones the hand's own
 * controls do.
 *
 * `createWindow` and `removeWindow` above run through `withFill`; `resizeWindow`,
 * `moveWindow`, `resizeSeam` and `swapWindows` deliberately do not. That split
 * is not arbitrary and the command layer has to keep it: filling is what makes
 * the desk cover the screen when its CONTENTS change, and it is the exact
 * opposite of what a geometry command wants — re-tiling after "make this window
 * bigger" puts the window straight back to the size it was, so the command can
 * never do anything at all. That was true of this store for one afternoon and
 * only showed up in the running app.
 *
 * `compare_symbol` is here because it adds windows. Everything absent either
 * changes no window list or IS the layout.
 */
const FILLED_BY_HAND: ReadonlySet<string> = new Set([
  'create_window',
  'remove_window',
  'compare_symbol',
])

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => {
  /**
   * Arm an expiry for each of `ids` and return the highlight set including them.
   *
   * ADDITIVE, and that is the whole repair: a flash already in flight belongs
   * to an earlier action and keeps the time that action bought it. A window
   * flashed again while it is still flashing has its clock restarted but not
   * its animation — the class never left, and CSS will not replay a keyframe it
   * is already inside. That case is a hand repeating itself inside 1400ms,
   * where a second flash would be indistinguishable from the first anyway.
   *
   * It returns the set rather than writing it so the caller can fold the
   * highlight into the SAME `set` as the workspace. Two writes would emit the
   * desk twice to every subscriber, and a listener counting workspace updates
   * would see each one double.
   *
   * Expiring on a timer rather than in the component keeps the flash from
   * restarting on every unrelated re-render.
   */
  function beginFlash(current: string[], ids: readonly string[]): string[] {
    // Nothing to add: hand the SAME array back. A seam drag runs this every few
    // pixels, and a fresh array each time would re-render every window on the
    // desk to say that nothing about the highlight had changed.
    if (ids.length === 0) return current

    for (const id of ids) {
      const running = highlightTimers.get(id)
      if (running) clearTimeout(running)
      highlightTimers.set(
        id,
        setTimeout(() => {
          highlightTimers.delete(id)
          set((state) =>
            state.highlighted.includes(id)
              ? { highlighted: state.highlighted.filter((held) => held !== id) }
              : state,
          )
        }, HIGHLIGHT_MS),
      )
    }

    return [...current, ...ids.filter((id) => !current.includes(id))]
  }

  /** Stop every flash at once. Only a whole different desk does this — see
   *  `replaceWorkspace`. */
  function cancelFlashes(): void {
    for (const timer of highlightTimers.values()) clearTimeout(timer)
    highlightTimers.clear()
  }

  /**
   * The single funnel. Every mutator — human or agent — routes through here.
   *
   * A failed outcome carries the workspace back UNCHANGED (the reducer's
   * contract), so committing it unconditionally is safe and keeps the failure
   * visible in `lastResult` instead of silently doing nothing.
   */
  function dispatch(
    run: (workspace: Workspace) => ToolOutcome,
    options?: { highlight?: boolean },
  ): ToolResult {
    const outcome = run(get().workspace)
    const touched =
      outcome.result.ok && options?.highlight !== false ? outcome.result.windowIds : []

    set({
      workspace: outcome.workspace,
      lastResult: outcome.result,
      highlighted: beginFlash(get().highlighted, touched),
      // Here rather than in `removeWindow`, because closing a window is not the
      // only way to lose one: `remove_window` also arrives through the palette
      // and through a hotkey, and all three come past this point. One rule, in
      // the one funnel — focus names a window that is on the desk, or nothing.
      focusedWindowId: stillThere(get().focusedWindowId, outcome.workspace),
    })

    return outcome.result
  }

  /** The focused id, or null if that window is no longer on this desk. */
  function stillThere(focusedWindowId: string | null, workspace: Workspace): string | null {
    if (focusedWindowId === null) return null
    return workspace.windows.some((w) => w.id === focusedWindowId) ? focusedWindowId : null
  }

  const asUser = { createdBy: 'user' as const }

  /**
   * Run `action`, then re-tile the desk it produced.
   *
   * This is what "the windows fill the view" means in practice: a hand-added
   * window does not land in whatever hole `findSlot` could see and a closed one
   * does not leave a gap behind — the desk is laid out again, filling the
   * screen, every time the user changes what is on it.
   *
   * The ACTION's result is what comes back, so the summary and the flash still
   * describe what the user did rather than the tiling that followed. A failed
   * action is returned untouched: there is nothing to retile, and the reducer's
   * unchanged workspace has to survive all the way out.
   *
   * Only the manual paths do this. An agent turn arranges its own desk and says
   * so; retiling behind it would overwrite a layout it just explained.
   */
  function withFill(action: (workspace: Workspace) => ToolOutcome) {
    return (workspace: Workspace): ToolOutcome => {
      const outcome = action(workspace)
      if (!outcome.result.ok) return outcome
      const tiled = tileWorkspaceFn(outcome.workspace, { template: get().layoutTemplate }, asUser)
      return tiled.result.ok ? { workspace: tiled.workspace, result: outcome.result } : outcome
    }
  }

  return {
    workspace: createDefaultWorkspace(),
    layoutTemplate: 'auto',
    lastResult: null,
    highlighted: [],
    focusedWindowId: null,

    /* Cheap on purpose: this is a cursor, not a selection model. Pointer-down
       anywhere in a window frame sets it (WorkspaceGrid), the active-window
       border says which one it is, and nothing else in the app reads it except
       the command layer. */
    focusWindow: (windowId) => {
      set({ focusedWindowId: stillThere(windowId, get().workspace) })
    },

    moveWindow: (windowId, x, y) => {
      dispatch((ws) => moveWindowFn(ws, { windowId, x, y }, asUser))
    },

    resizeWindow: (windowId, w, h) => {
      dispatch((ws) => resizeWindowFn(ws, { windowId, w, h }, asUser))
    },

    resizeSeam: (args) => {
      dispatch((ws) => resizeSeamFn(ws, args, asUser), { highlight: false })
    },

    removeWindow: (windowId) => {
      dispatch(withFill((ws) => removeWindowFn(ws, { windowId }, asUser)))
    },

    configureWindow: (windowId, config) => {
      dispatch((ws) => configureWindowFn(ws, { windowId, config }, asUser))
    },

    createWindow: (input) => {
      dispatch(withFill((ws) => createWindowFn(ws, input, asUser)))
    },

    swapWindows: (args) => {
      dispatch((ws) => swapWindowsFn(ws, args, asUser))
    },

    insertWindowBeside: (args) => {
      dispatch((ws) => insertWindowBesideFn(ws, args, asUser))
    },

    tile: (template) => {
      set({ layoutTemplate: template })
      dispatch((ws) => tileWorkspaceFn(ws, { template }, asUser))
    },

    setWorkspaceContext: (args) => {
      dispatch((ws) => setWorkspaceContextFn(ws, args, asUser))
    },

    setWindowContextBinding: (args) => {
      dispatch((ws) => setWindowContextBindingFn(ws, args, asUser))
    },

    renameWorkspace: (name) => {
      dispatch((ws) => renameWorkspaceFn(ws, { name }, asUser))
    },

    arrange: () => {
      dispatch((ws) => arrangeWorkspaceFn(ws, {}, asUser))
    },

    // Note this is the SAME dispatch, and therefore the same reducer, as every
    // handler above. `applyToolCall` validates the call against the tool
    // schemas before touching state.
    //
    // It is also the ONLY place in this file that turns a `ToolCall` into
    // state — the hand's mutators above call the reducer functions by name, and
    // `applyCommandCall` below routes through here. A second `applyToolCall` in
    // this file would be the second dispatch path the whole architecture exists
    // to prevent; `workspaceStore.test.ts` asserts there is not one.
    applyAgentCall: (call, options) => {
      const run = (ws: Workspace): ToolOutcome =>
        applyToolCall(ws, call, options?.origin === undefined ? undefined : { createdBy: options.origin })
      // Opt-in, and off for the agent. `withFill` is what the toolbar's `+`
      // does; an agent turn arranges its own desk and must not be retiled
      // behind.
      return dispatch(options?.fill === true ? withFill(run) : run)
    },

    // A hand, so it fills where a hand fills; typed, so it is a `command`. Both
    // halves are set HERE and neither is `applyAgentCall`'s default — and it
    // goes through `applyAgentCall` rather than beside it, which is the
    // invariant the command layer was designed around. See the interface above.
    applyCommandCall: (call) =>
      get().applyAgentCall(call, {
        origin: 'command',
        fill: FILLED_BY_HAND.has(call.name),
      }),

    /**
     * Replace the desk wholesale — and work out, from the two snapshots, what
     * is worth flashing.
     *
     * This is not only load and restore. It is also **the path every agent
     * action actually arrives on**: the loop runs in main, applies each tool
     * call through the same reducer, and emits the whole desk back per call
     * (`agent-events.ts`), which `agentStore.ingest` forwards straight to here.
     * `applyAgentCall` above is the store's agent entry point but nothing in
     * the running app calls it — so as long as this function cleared the
     * highlight, *"newly created window briefly highlights"* had never
     * once fired for an agent, which is what it was written for.
     *
     * The diff is the only way back: the event carries a `Workspace` and not
     * the reducer's `windowIds`, and widening that protocol is another track's
     * file. Two snapshots of the same desk say enough — a window that is new,
     * or one now showing something else, is what a flash is FOR.
     *
     * A different desk id is a different desk (load, restore, home starting a
     * fresh one). Nothing on it is new in the sense that matters; every window
     * is. So it flashes nothing and drops the flashes still in flight, which
     * belonged to a desk that is no longer on screen.
     */
    replaceWorkspace: (workspace) => {
      const previous = get().workspace

      // A different desk is a different desk. Whatever was focused belonged to
      // the one that is no longer on screen, so the cursor goes with it.
      if (workspace.id !== previous.id) {
        cancelFlashes()
        set({ workspace, lastResult: null, highlighted: [], focusedWindowId: null })
        return
      }

      const before = new Map(previous.windows.map((w) => [w.id, w]))
      const changed = workspace.windows
        .filter((w) => {
          const was = before.get(w.id)
          return was === undefined || showsSomethingElse(was, w)
        })
        .map((w) => w.id)

      set({
        workspace,
        lastResult: null,
        highlighted: beginFlash(get().highlighted, changed),
        // The SAME desk, so focus survives — but only if the window did. An
        // agent turn arrives here as a whole new window list, and a turn that
        // closed the focused window would otherwise leave `P` pointing at
        // nothing and doing nothing, silently.
        focusedWindowId: stillThere(get().focusedWindowId, workspace),
      })
    },

    forkWorkspace: (name) => {
      const next = forkWorkspaceFn(get().workspace, name !== undefined ? { name } : {})
      set({ workspace: next })
      return next
    },
  }
})
