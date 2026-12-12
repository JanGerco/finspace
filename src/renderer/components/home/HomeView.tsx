// Home — the surface a session starts on.
//
// The desk used to be the whole app: launch it and you were standing in front
// of an empty twelve-column grid with a rail down each side. That is the right
// screen to WORK on and the wrong one to ARRIVE at. It shows a workspace
// before the user has said what they are working on, it puts the account —
// the one thing the app needs from them — behind a popover in the corner, and
// it files every desk they have ever built into a 220px column of text.
//
// So the shell has two surfaces now. This one asks the question the whole app
// is organised around and offers the three ways to answer it: describe the
// desk and let the agent build it, pick an asset and start from a standard
// one, or reopen a desk that already exists. The desk itself is unchanged — it
// is now something you enter rather than something you land in.
//
// Home owns no state the desk could disagree with. The instruction goes
// through the same `useAgentLoop` send path the rail uses, the asset buttons
// go through the same store mutators as the desk bar, and the saved desks come
// from the same hook that feeds the rail (one action layer, one seam).

import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import type { Symbol } from '@shared/primitives'
import { commonSymbols } from '@shared/symbol-universe'
import {
  createDefaultWorkspace,
  createWorkspace,
  deserializeWorkspace,
  isSymbolPinned,
} from '@shared/workspace'
import type { FinancialWindow, Workspace } from '@shared/workspace'
import { Menu } from '@/components/ui/Menu'
import type { MenuOption } from '@/components/ui/Menu'
import { Composer } from '@/components/agent/Composer'
import { useAgentLoop } from '@/components/agent/useAgentLoop'
import { AddressForm } from '@/components/account/AddressForm'
import { useMarketStore } from '@/stores/marketStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { formatAddress } from '@/lib/address'
import { formatRelativeTime } from '@/lib/relative-time'
import { cn } from '@/lib/cn'
import { DeskThumbnail } from './DeskThumbnail'

/** Structural on purpose: home reads three fields off a saved desk, and saying
 *  exactly that keeps it independent of what the bridge returns. */
export interface SavedDeskRow {
  id: string
  name: string
  updatedAt: string
}

export interface HomeViewProps {
  address: string | null
  onAddress: (address: string) => void
  rows: readonly SavedDeskRow[]
  /** False until the first listing lands. A grid that says "nothing here"
   *  before it has looked is telling the user something untrue. */
  loaded: boolean
  /** The desk currently being read off disk, if any. */
  busyId: string | null
  error: string | null
  onOpenSaved: (id: string) => void
  /** Deletes saved desks. A list, because the wall deletes in bulk. */
  onRemove: (ids: readonly string[]) => Promise<void>
  onRename: (id: string, name: string) => Promise<void>
  /** Leave home for the desk. Every path out of here goes through it, so the
   *  view change lives with the shell rather than being decided in four
   *  places. */
  onEnterDesk: () => void
}

export function HomeView({
  address,
  onAddress,
  rows,
  loaded,
  busyId,
  error,
  onOpenSaved,
  onRemove,
  onRename,
  onEnterDesk,
}: HomeViewProps): JSX.Element {
  const { busy, send } = useAgentLoop()

  function ask(message: string): void {
    // A sentence typed here starts a NEW desk. The hero asks what you are
    // trading and the sub-heading promises the agent builds the desk you
    // describe, so the desk the store happens to be holding — the starter one,
    // or a saved one opened earlier in the session and left behind on the way
    // back to home — has nothing to do with the request. Sending against it is
    // what made the agent answer "the desk already had every window type
    // FinSpace offers on BTC" to somebody asking for a BTC desk: it read a
    // stranger's six windows, correctly found nothing to create, and
    // rearranged. Returning to existing work is the wall of cards below, and
    // `onOpenSaved` is untouched.
    //
    // EMPTY rather than the default starting desk, for the same reason: the point
    // of the sentence is that the agent decides what belongs here, and handing
    // it a chart/tape/stats desk it did not choose invites a milder version of
    // the same answer. Named like the starter desk so an unshaped save still
    // falls back to "FinSpace" rather than to a schema default.
    //
    // Nothing is lost by replacing what was there. The wall is fed from disk,
    // and a desk that reached the store by being opened from it still has its
    // file; the desk this discards is a copy.
    useWorkspaceStore.getState().replaceWorkspace(createWorkspace({ name: 'FinSpace' }))

    // Then sent, and only then the view changes: the new desk is in place
    // before the agent's first `get_workspace_state` can read it, and the turn
    // is already open by the time the desk appears, so the transcript is
    // mid-turn rather than empty and the user watches the windows land.
    send(message)
    onEnterDesk()
  }

  return (
    <main className="home" data-testid="home-view">
      <div className="home-inner">
        {/* The question, the box that answers it, and the assets — centred and
            held to a reading width. The desk wall below runs the full width of
            the window: a wall of cards wants every column it can get, and a
            headline three feet wide does not. */}
        <div className="home-head">
          <h1 className="home-hero">What are you trading today?</h1>
          <p className="home-sub t-body">
            Describe the desk you want and the agent builds it — or start from an asset and change
            it from there.
          </p>

          <Composer
            hero
            busy={busy}
            onSend={ask}
            onCancel={() => undefined}
            placeholder="Show me BTC funding next to the book"
          />

          <AssetRow onStart={onEnterDesk} />
        </div>

        <AccountBlock address={address} onAddress={onAddress} />

        <Recents
          rows={rows}
          loaded={loaded}
          busyId={busyId}
          error={error}
          onOpenSaved={onOpenSaved}
          onRemove={onRemove}
          onRename={onRename}
        />
      </div>
    </main>
  )
}

/* ── Assets ───────────────────────────────────────────────────────────────
   The busiest markets the venue lists, laid out flat and round. This was the
   closed vocabulary from primitives.ts, and the note here said that if SYMBOLS
   ever grew past a handful the row would have to become a scroller. The live
   venue listing grew it to several hundred, and a scroller of three hundred circles is
   not a starting point, it is a chore — so the row shows the FIRST FEW, which
   the venue orders by 24h volume, and the whole universe is reached from the
   desk once it is open.

   This is the first screen of a session, which is what settles it: the job here
   is to get someone onto a desk in one click, not to be the place the tail of
   the listing is browsed. Anything outside these is one Ctrl+K away the moment
   the desk exists.                                                          */

/** Circles in the row. Three is what it held when three was everything, and it
 *  is still what fits beside the instruction field without wrapping. */
const HOME_ASSETS = 3

function AssetRow({ onStart }: { onStart: () => void }): JSX.Element {
  const active = useWorkspaceStore((st) => st.workspace.context.symbol)
  const windowCount = useWorkspaceStore((st) => st.workspace.windows.length)
  // Subscribed so the row repaints when the venue answers; `commonSymbols` is a
  // plain cache and would otherwise render empty forever at boot.
  useMarketStore((st) => st.universe)
  const offered = commonSymbols(HOME_ASSETS)

  function start(symbol: Symbol): void {
    const store = useWorkspaceStore.getState()

    // An EMPTY desk gets furnished — with the default starting desk, not with a
    // second idea of what one is. A desk that already has windows on it is
    // somebody's work, and "start on SOL" must not be a synonym for "throw
    // away what I built": pointing it at the asset is the whole action there,
    // and pinned windows keep their own symbol exactly as they do from the
    // desk bar.
    if (store.workspace.windows.length === 0) {
      store.replaceWorkspace(createDefaultWorkspace({ symbol }))
    } else {
      store.setWorkspaceContext({ symbol })
    }
    onStart()
  }

  return (
    <div className="home-assets" data-testid="home-assets">
      {offered.map((symbol) => (
        <button
          key={symbol}
          type="button"
          className="asset"
          data-active={symbol === active}
          onClick={() => start(symbol)}
          title={
            windowCount === 0
              ? 'Start a ' + symbol + ' desk — chart, tape and stats'
              : 'Point the desk at ' + symbol
          }
          data-testid={'home-asset-' + symbol}
        >
          <span className="asset-mark" aria-hidden>
            {symbol}
          </span>
          <span className="asset-label t-hint">
            {windowCount === 0 ? 'start a desk' : 'open on ' + symbol}
          </span>
        </button>
      ))}
    </div>
  )
}

/* ── Account ──────────────────────────────────────────────────────────────
   The same field the top bar's popover carries, in the one place a first-time
   user is actually looking. Positions and fills are the half of this app that
   needs an address, and finding that out from a corner button is a worse first
   minute than being asked plainly.                                          */

function AccountBlock({
  address,
  onAddress,
}: {
  address: string | null
  onAddress: (address: string) => void
}): JSX.Element {
  const [editing, setEditing] = useState(false)

  if (address && !editing) {
    return (
      <section className="home-account" data-testid="home-account">
        <span className="dot dot-ok" aria-hidden />
        <span className="t-num" title={address}>
          {formatAddress(address)}
        </span>
        <span className="t-hint">reading positions and fills for this address</span>
        <div className="flex-1" />
        <button
          type="button"
          className="btn"
          onClick={() => setEditing(true)}
          data-testid="home-account-change"
        >
          Change
        </button>
      </section>
    )
  }

  return (
    <section className="home-account home-account-open" data-testid="home-account">
      <div className="mb-2 flex items-baseline gap-3">
        <span className="t-label">Your account</span>
        <span className="t-hint">
          public address only — no keys, no seed phrase, no trading permission
        </span>
      </div>
      <AddressForm
        onSubmit={(next) => {
          onAddress(next)
          setEditing(false)
        }}
        submitLabel={address ? 'Replace' : 'Add'}
        hint={<span className="t-hint">(optional — the desk works without one)</span>}
        testId="home-account-form"
      />
    </section>
  )
}

/* ── Recents ──────────────────────────────────────────────────────────────
   Saved desks as a wall rather than as a rail. Same rows and the same open path; what
   is new is that a desk is recognisable by its SHAPE, which is what the rail
   could never show and what a trader actually remembers.

   The wall is the one list in this app that grows without limit — every save
   adds a card and nothing takes one away — so it is also the one that has to
   be searched rather than scanned. Three controls, in the order they get
   reached for: the name you half-remember, the asset you were watching, and
   the order the wall is in.                                                 */

/** 'all' is a filter state rather than an asset, so it is spelled out instead
 *  of smuggled in as null — the segmented control has to draw it. */
type AssetFilter = 'all' | Symbol

/** Asset chips on the filter row. Past this many the control is wider than the
 *  wall it filters. */
const ASSET_FILTER_CHIPS = 6

/**
 * The filter's chips, read off the DESKS rather than off the venue.
 *
 * It used to be `['all', ...SYMBOLS]`, which was the same list as the venue's
 * because the venue's was three. Now they are different lists and the desks are
 * plainly the right one: this control filters a wall of saved desks, and a chip
 * for a market nobody has ever built a desk on is a chip that can only ever
 * return nothing.
 *
 * Ordered by how many desks carry each market, so the filter's first chip is
 * the thing most of the wall is about. A desk whose body has not been read yet
 * contributes nothing — the same conservatism `shown` applies when matching.
 */
function assetFilters(previews: ReadonlyMap<string, DeskPreview>): readonly AssetFilter[] {
  const counts = new Map<Symbol, number>()
  for (const preview of previews.values()) {
    for (const asset of preview.assets) counts.set(asset, (counts.get(asset) ?? 0) + 1)
  }
  const ranked = [...counts.entries()]
    .sort((a, b) => (b[1] === a[1] ? a[0].localeCompare(b[0]) : b[1] - a[1]))
    .slice(0, ASSET_FILTER_CHIPS)
    .map(([asset]) => asset)
  return ['all', ...ranked]
}

type DeskSort = 'recent' | 'name'

const SORT_OPTIONS: readonly MenuOption<DeskSort>[] = [
  { value: 'recent', label: 'Last saved', hint: 'newest first' },
  { value: 'name', label: 'Name', hint: 'A to Z' },
]

/**
 * Every asset a desk actually shows.
 *
 * Not just `context.symbol`: a comparison desk sits on one asset and pins
 * windows to another, and somebody filtering for ETH means "the desks where I
 * was looking at ETH" — which includes every one of those.
 */
function assetsOf(workspace: Workspace): readonly Symbol[] {
  const found = new Set<Symbol>([workspace.context.symbol])
  for (const window of workspace.windows) {
    const bound = window.contextBinding.symbol
    if (isSymbolPinned(window) && bound !== 'workspace') found.add(bound)
  }
  return [...found]
}

const CARD_ACTIONS: readonly MenuOption<'rename' | 'delete'>[] = [
  { value: 'rename', label: 'Rename' },
  { value: 'delete', label: 'Delete' },
]

function Recents({
  rows,
  loaded,
  busyId,
  error,
  onOpenSaved,
  onRemove,
  onRename,
}: {
  rows: readonly SavedDeskRow[]
  loaded: boolean
  busyId: string | null
  error: string | null
  onOpenSaved: (id: string) => void
  onRemove: (ids: readonly string[]) => Promise<void>
  onRename: (id: string, name: string) => Promise<void>
}): JSX.Element {
  const previews = useDeskPreviews(rows)
  const [query, setQuery] = useState('')
  const [asset, setAsset] = useState<AssetFilter>('all')
  const [sort, setSort] = useState<DeskSort>('recent')

  // Selection is the wall's, not a card's: a range needs to know what is
  // between two cards, and only the list that laid them out does.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [confirmingBulk, setConfirmingBulk] = useState(false)
  const lastPicked = useRef<string | null>(null)

  const filters = useMemo(() => assetFilters(previews), [previews])
  const filtering = query.trim() !== '' || asset !== 'all'

  // A chip can disappear when the desk that justified it is deleted, and a
  // filter pinned to a chip that is no longer drawn is a wall that looks empty
  // for no visible reason.
  useEffect(() => {
    if (asset !== 'all' && !filters.includes(asset)) setAsset('all')
  }, [asset, filters])

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const matching = rows.filter((row) => {
      if (needle !== '' && !row.name.toLowerCase().includes(needle)) return false
      if (asset === 'all') return true
      // A desk whose body has not been read yet has no assets to match on, so
      // it is left out rather than let through: a wall filtered to ETH that
      // shows a desk because nothing is known about it is the worse answer.
      return previews.get(row.id)?.assets.includes(asset) ?? false
    })

    // Main lists newest-first, so 'recent' is the order it arrived in. Sorting
    // by name leaves equal names where they were, because sort() is stable.
    return sort === 'name'
      ? [...matching].sort((a, b) => a.name.localeCompare(b.name))
      : matching
  }, [rows, query, asset, sort, previews])

  // A deleted desk must not stay selected, or the count keeps promising a
  // card that is not on the wall any more.
  useEffect(() => {
    setSelected((current) => {
      const alive = new Set([...current].filter((id) => rows.some((row) => row.id === id)))
      return alive.size === current.size ? current : alive
    })
  }, [rows])

  function clearFilters(): void {
    setQuery('')
    setAsset('all')
  }

  function clearSelection(): void {
    setSelected(new Set())
    setConfirmingBulk(false)
    lastPicked.current = null
  }

  /**
   * Toggles one card, or — with shift — everything between it and the last one
   * picked, in the order the wall is currently drawn. The range follows the
   * SHOWN order rather than the saved order, because the row you are shift-
   * clicking to is the one you can see.
   */
  function pick(id: string, extend: boolean): void {
    setConfirmingBulk(false)

    // The anchor is read HERE, not inside the updater. React runs an updater
    // when it renders, which is after this function has already moved the
    // anchor to the card just clicked — so a range read in there is always a
    // range from a card to itself, and shift silently did nothing.
    const anchor = lastPicked.current
    const from = anchor === null ? -1 : shown.findIndex((row) => row.id === anchor)
    const to = shown.findIndex((row) => row.id === id)

    setSelected((current) => {
      const next = new Set(current)

      if (extend && from >= 0 && to >= 0) {
        const [lo, hi] = from < to ? [from, to] : [to, from]
        for (const row of shown.slice(lo, hi + 1)) next.add(row.id)
        return next
      }

      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    lastPicked.current = id
  }

  async function deleteSelected(): Promise<void> {
    const ids = [...selected]
    clearSelection()
    await onRemove(ids)
  }

  return (
    <section className="home-recents" data-testid="home-recents">
      <div className="home-section-head">
        <span className="t-label">Your desks</span>

        {/* Beside the label, not at the far end. It changes width as you
            filter — "9" becomes "5 of 9" — and at the end of the row that
            width change slides every control sideways under the cursor that
            just clicked one. */}
        <span className="t-hint" data-testid="home-desk-count">
          {!loaded ? '—' : filtering ? shown.length + ' of ' + rows.length : rows.length}
        </span>

        <div className="flex-1" />

        {/* The controls appear once there is a wall to control, and stay while
            one is in force — the way out of an empty result is the thing that
            emptied it. */}
        {rows.length > 0 || filtering ? (
          <div className="home-filters" data-testid="home-filters">
            <input
              className="field home-filter-name"
              placeholder="find a desk"
              aria-label="Find a desk by name"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-testid="home-filter-name"
            />

            <div className="seg" role="radiogroup" aria-label="Filter desks by asset">
              {filters.map((option) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={asset === option}
                  className="seg-item"
                  data-active={asset === option}
                  title={
                    option === 'all'
                      ? 'Every desk'
                      : 'Desks showing ' + option + ', including ones that pin it to a window'
                  }
                  onClick={() => setAsset(option)}
                  data-testid={'home-filter-asset-' + option}
                >
                  {option === 'all' ? 'All' : option}
                </button>
              ))}
            </div>

            <Menu
              label="Order the desks"
              options={SORT_OPTIONS}
              value={sort}
              onSelect={setSort}
              className="btn"
              align="end"
              testId="home-filter-sort"
            >
              {sort === 'recent' ? 'Last saved' : 'Name'}
            </Menu>
          </div>
        ) : null}
      </div>

      {error ? (
        <p className="t-hint m-0 py-2 text-[rgb(var(--alert))]" role="alert">
          {error}
        </p>
      ) : null}

      {loaded && rows.length === 0 ? (
        <p className="t-body m-0 py-3 text-[rgb(var(--fg-muted))]">
          Nothing saved yet. Build a desk, then press <span className="t-hint">save desk</span> — it
          lands here.
        </p>
      ) : null}

      {selected.size > 0 ? (
        <div className="home-selection" data-testid="home-selection">
          <span className="t-label text-[rgb(var(--accent))]">
            {selected.size} selected
          </span>

          <div className="flex-1" />

          {confirmingBulk ? (
            <>
              {/* The count again, because this is the sentence that matters
                  and a bar that just says "confirm" is asking you to trust
                  what you clicked a second ago. */}
              <span className="t-hint">
                delete {selected.size} saved desk{selected.size === 1 ? '' : 's'}? the desks on
                screen are untouched
              </span>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void deleteSelected()}
                data-testid="home-selection-delete-confirm"
              >
                Delete
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setConfirmingBulk(false)}
                data-testid="home-selection-cancel"
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setConfirmingBulk(true)}
                data-testid="home-selection-delete"
              >
                Delete
              </button>
              <button
                type="button"
                className="btn"
                onClick={clearSelection}
                data-testid="home-selection-clear"
              >
                Clear
              </button>
            </>
          )}
        </div>
      ) : null}

      {loaded && rows.length > 0 && shown.length === 0 ? (
        <p className="t-body m-0 flex items-center gap-3 py-3" data-testid="home-no-match">
          <span className="text-[rgb(var(--fg-muted))]">No desk matches that.</span>
          <button
            type="button"
            className="btn"
            onClick={clearFilters}
            data-testid="home-filter-clear"
          >
            Clear
          </button>
        </p>
      ) : null}

      <div className="home-grid">
        {shown.map((row) => {
          const preview = previews.get(row.id)
          return (
            <DeskCard
              key={row.id}
              row={row}
              windows={preview?.windows}
              busy={busyId === row.id}
              selected={selected.has(row.id)}
              picking={selected.size > 0}
              onOpen={() => onOpenSaved(row.id)}
              onPick={(extend) => pick(row.id, extend)}
              onRename={(name) => onRename(row.id, name)}
              onDelete={() => onRemove([row.id])}
            />
          )
        })}
      </div>
    </section>
  )
}

/**
 * One saved desk.
 *
 * The card is a BUTTON while it is just a card — the whole thing opens the
 * desk, which is what nine clicks out of ten want. It stops being one while it
 * is being renamed or is asking about a delete, because a text field inside a
 * button is neither valid HTML nor operable, and a confirm you have to hit
 * exactly is a confirm people miss.
 *
 * Once anything on the wall is picked the wall is in selecting mode, and the
 * same button picks instead of opening. Building a set of five is five plain
 * clicks anywhere on the card, not five clicks that each have to find the
 * checkbox — and no click in the middle of that job throws the wall away and
 * opens a desk. Clearing the last one puts opening back.
 *
 * The checkbox and the menu are siblings of that button rather than children
 * of it, for the same reason: two controls that must not open the desk cannot
 * live inside the control that does.
 */
function DeskCard({
  row,
  windows,
  busy,
  selected,
  picking,
  onOpen,
  onPick,
  onRename,
  onDelete,
}: {
  row: SavedDeskRow
  windows: readonly FinancialWindow[] | undefined
  busy: boolean
  selected: boolean
  /** True while anything on the wall is selected — the checkboxes stay out
   *  once one is on, so the set you are building is visible without hovering
   *  every card to find out what is in it. */
  picking: boolean
  onOpen: () => void
  onPick: (extend: boolean) => void
  onRename: (name: string) => void
  onDelete: () => void
}): JSX.Element {
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(row.name)
  const [confirming, setConfirming] = useState(false)

  function startRename(): void {
    setDraft(row.name)
    setConfirming(false)
    setRenaming(true)
  }

  function commitRename(): void {
    setRenaming(false)
    const name = draft.trim()
    if (name !== '' && name !== row.name) onRename(name)
  }

  const face = (
    <>
      <div className="desk-card-thumb">
        {windows === undefined ? (
          // Unread, not empty. The card is openable throughout — the only
          // thing still missing is the picture.
          <div className="thumb thumb-empty">
            <span className="t-hint">…</span>
          </div>
        ) : (
          <DeskThumbnail windows={windows} />
        )}
      </div>

      {renaming ? (
        <input
          className="field desk-card-rename"
          value={draft}
          autoFocus
          aria-label={'Rename ' + row.name}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitRename()
            }
            // Escape puts the old name back rather than committing the draft —
            // the one gesture everybody expects to mean "forget it".
            if (e.key === 'Escape') {
              e.preventDefault()
              setRenaming(false)
              setDraft(row.name)
            }
          }}
          data-testid={'desk-card-rename-' + row.id}
        />
      ) : (
        <div className="desk-card-name t-body">{row.name}</div>
      )}

      {confirming ? (
        <div className="desk-card-meta desk-card-confirm">
          <span className="t-hint">delete the saved copy?</span>
          <button
            type="button"
            className="btn btn-danger"
            onClick={onDelete}
            data-testid={'desk-card-delete-confirm-' + row.id}
          >
            Delete
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setConfirming(false)}
            data-testid={'desk-card-delete-cancel-' + row.id}
          >
            Keep
          </button>
        </div>
      ) : (
        <div className="desk-card-meta">
          <span className="t-hint">{busy ? 'working…' : formatRelativeTime(row.updatedAt)}</span>
          {windows && windows.length > 0 ? (
            <span className="t-hint">
              {windows.length} window{windows.length === 1 ? '' : 's'}
            </span>
          ) : null}
        </div>
      )}
    </>
  )

  const settled = !renaming && !confirming

  return (
    <article
      className={cn('desk-card', busy && 'is-busy', selected && 'is-selected')}
      data-selected={selected}
      data-testid={'desk-card-shell-' + row.id}
    >
      {settled ? (
        <button
          type="button"
          className="desk-card-open"
          onClick={(e) => (picking ? onPick(e.shiftKey) : onOpen())}
          title={row.name}
          data-testid={'desk-card-' + row.id}
        >
          {face}
        </button>
      ) : (
        <div className="desk-card-open">{face}</div>
      )}

      <div className={cn('desk-card-controls', (picking || selected) && 'is-shown')}>
        <input
          type="checkbox"
          className="desk-card-pick"
          checked={selected}
          aria-label={'Select ' + row.name}
          // The shift is only readable on the click, so the change handler is
          // there rather than on onChange — which React fires without it.
          onChange={() => undefined}
          onClick={(e) => onPick(e.shiftKey)}
          data-testid={'desk-card-pick-' + row.id}
        />

        <Menu
          label={'Actions for ' + row.name}
          options={CARD_ACTIONS}
          onSelect={(action) => (action === 'rename' ? startRename() : setConfirming(true))}
          className="desk-card-menu"
          align="end"
          testId={'desk-card-menu-' + row.id}
        >
          <span aria-hidden>···</span>
        </Menu>
      </div>
    </article>
  )
}

/** What a card draws and what the filters read: both come out of the saved
 *  body, so both are read once, together. */
interface DeskPreview {
  windows: readonly FinancialWindow[]
  assets: readonly Symbol[]
}

/**
 * The saved body of every desk, for the cards and the filters.
 *
 * A summary row carries a name and a date and nothing about shape or asset, so
 * the body has to be read — one load per desk, once, keyed by `id@updatedAt`
 * so that a re-save is picked up and a re-render is not. Best-effort
 * throughout: a body the reducer cannot read yields no picture, and the card
 * still opens, which is where that failure is reported by the code that owns
 * opening.
 */
function useDeskPreviews(rows: readonly SavedDeskRow[]): ReadonlyMap<string, DeskPreview> {
  const [previews, setPreviews] = useState<ReadonlyMap<string, DeskPreview>>(() => new Map())
  const requested = useRef(new Set<string>())
  const mounted = useRef(true)

  // Tracked across the component's whole life rather than per effect run: the
  // listing arrives as a new array on every refresh, and a per-run flag would
  // cancel loads that are still in flight from the run before it.
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    const api = window.api
    if (!api) return

    for (const row of rows) {
      const key = row.id + '@' + row.updatedAt
      if (requested.current.has(key)) continue
      requested.current.add(key)

      void api.workspaces
        .load(row.id)
        .then((record) => {
          if (!mounted.current || !record) return
          const parsed = deserializeWorkspace(record.workspace)
          if (!parsed.ok) return
          const preview: DeskPreview = {
            windows: parsed.workspace.windows,
            assets: assetsOf(parsed.workspace),
          }
          setPreviews((current) => new Map(current).set(row.id, preview))
        })
        .catch(() => undefined)
    }
  }, [rows])

  return previews
}
