// The renderer's half of feed sharing.
//
// Windows do not fetch, and they do not talk to the bridge. They ask this store
// for a KEY; the store refcounts it, and hands the first ref for a key across
// IPC. Main's registry then collapses every renderer's refs into one upstream
// feed. Ten BTC windows are one subscription here and one connection there.
//
// State that belongs on screen (feed values) lives in zustand. State that does
// not (how many windows hold a key) lives in a module-level map — putting a
// refcount in the store would re-render every window each time any window
// mounted.

import { create } from 'zustand'
import { feedKeyId, type FeedKey, type FeedKeyId, type FeedState } from '@shared/models/feed'
import type { Symbol } from '@shared/primitives'
import { setSymbolUniverse } from '@shared/symbol-universe'
import type { FinSpaceDataSource } from '../../preload/api-types'

interface MarketStore {
  /** Keyed by `feedKeyId`. A key absent from here has never reported — which a
   *  window renders as "connecting", distinct from a feed in `loading`. */
  feeds: Record<FeedKeyId, FeedState>
  /** Null until main answers. The status bar must not claim "live" before it
   *  has been told, so this is genuinely three-valued. */
  source: FinSpaceDataSource | null
  /**
   * What the venue lists, or null until main answers.
   *
   * Held in the store as WELL as in `symbol-universe.ts` because the two serve
   * different readers: the module-level cache is what shared code — the
   * reducer, the grammar, the registry — consults synchronously, and this is
   * what makes a React tree re-render when it arrives. One write, two readers,
   * and `setSymbolUniverse` is called from the same place this is set so they
   * cannot disagree.
   */
  universe: readonly Symbol[] | null
}

export const useMarketStore = create<MarketStore>(() => ({
  feeds: {},
  source: null,
  universe: null,
}))

/** Refs per key, this renderer only. Main keeps its own count across renderers. */
const refs = new Map<FeedKeyId, number>()

let detach: (() => void) | null = null

/**
 * The market half of the bridge, or null.
 *
 * Optional at every call site rather than asserted once: the preload is absent
 * under the test renderer, and a test that stubs only the parts of `window.api`
 * it cares about is a partial bridge too. Either way a window with no feed is a
 * state this app already renders, so there is nothing to throw about.
 */
function marketApi(): NonNullable<Window['api']>['market'] | null {
  return window.api?.market ?? null
}

/** Attach the one update listener, the first time anything subscribes. Doing it
 *  at import time would run before the bridge exists under the test renderer. */
function ensureAttached(): void {
  if (detach !== null) return
  const market = marketApi()
  if (market === null) return

  detach = market.onUpdate((state) => {
    useMarketStore.setState((current) => ({
      feeds: { ...current.feeds, [state.id]: state },
    }))
  })

  void market.source().then((source) => useMarketStore.setState({ source }))
  void loadSymbolUniverse()
}

/**
 * Fetch the venue's market list and install it in this process.
 *
 * Over the MARKET_FETCH channel that already carried a `symbols` request, so no
 * IPC surface was added for this. Main caches the answer behind a TTL, so
 * asking again after a reload costs nothing upstream.
 *
 * A failure is swallowed to `null`, which is not the same as an empty list: the
 * reducer's listing gate reads `null` as "cannot refuse" and the pickers read
 * it as "say the list is unavailable". Throwing here would take down whatever
 * called `acquireFeed`.
 */
export async function loadSymbolUniverse(): Promise<void> {
  const market = marketApi()
  if (market === null) return
  try {
    const result = await market.fetch({ kind: 'symbols' })
    if (result === null || !('kind' in result) || result.kind !== 'symbols') return
    setSymbolUniverse(result.symbols)
    useMarketStore.setState({ universe: result.symbols })
  } catch {
    // Left unloaded on purpose. See the docblock.
  }
}

/**
 * Take a ref on `key`. The first ref subscribes upstream; later ones are free.
 *
 * Safe to call with no bridge (the test renderer has no preload): the feed
 * simply never arrives and windows render their empty state, which is a real
 * state they have to handle anyway.
 */
export function acquireFeed(key: FeedKey): void {
  const id = feedKeyId(key)
  const next = (refs.get(id) ?? 0) + 1
  refs.set(id, next)
  if (next > 1) return

  ensureAttached()
  void marketApi()?.subscribe(key)
}

/** Release a ref. The last one out unsubscribes and drops the cached value, so
 *  a window reopened tomorrow shows "connecting" rather than yesterday's price. */
export function releaseFeed(key: FeedKey): void {
  const id = feedKeyId(key)
  const next = (refs.get(id) ?? 0) - 1
  if (next > 0) {
    refs.set(id, next)
    return
  }

  refs.delete(id)
  void marketApi()?.unsubscribe(key)
  useMarketStore.setState((current) => {
    if (current.feeds[id] === undefined) return current
    const feeds = { ...current.feeds }
    delete feeds[id]
    return { feeds }
  })
}

/** Reopen a failed feed now instead of waiting out its backoff. */
export function retryFeed(key: FeedKey): void {
  void marketApi()?.retry(key)
}

/**
 * Reopen every failed feed at once. Returns how many it asked for.
 *
 * This is the desk-wide counterpart of the per-window Retry button, and it
 * exists because during a venue outage the alternative is clicking six of them.
 *
 * It walks the STORE rather than the refcount map: the keys are already on the
 * feed states, and only the store knows which of them are actually in error —
 * asking main to restart a healthy feed is a no-op there, but it would also
 * mean this function could not report a count that meant anything.
 */
export function retryAllFailedFeeds(): number {
  const market = marketApi()
  if (market === null) return 0
  let asked = 0
  for (const state of Object.values(useMarketStore.getState().feeds)) {
    if (state.status !== 'error') continue
    void market.retry(state.key)
    asked += 1
  }
  return asked
}

/**
 * Test seam: drop every ref and cached value.
 *
 * Clears the universe in BOTH places it lives, for the same reason they are
 * written together — a suite that reset the store but left the module cache
 * standing would decide the outcome of whichever file vitest ran next in the
 * same process, and the failure would land somewhere else entirely.
 */
export function resetMarketStore(): void {
  detach?.()
  detach = null
  refs.clear()
  setSymbolUniverse(null)
  useMarketStore.setState({ feeds: {}, source: null, universe: null })
}
