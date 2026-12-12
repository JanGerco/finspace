// The refcounted subscription registry.
//
// One rule: N subscribers to the same key produce exactly ONE upstream
// connection or poll. Ten BTC windows share one upstream stream and one cached
// snapshot; the tenth to open gets the value the first one already has,
// synchronously, with no extra request.
//
// Venue-agnostic on purpose. The transport is injected, so the whole of this
// file is testable against a fake with fake timers — which is where the
// interesting behaviour (refcounting, dedupe, replay, teardown, backoff) is
// actually verified. Nothing here imports Hyperliquid.

import type { Millis } from '@shared/primitives'
import {
  feedKeyId,
  type FeedError,
  type FeedKey,
  type FeedKeyId,
  type FeedKind,
  type FeedPayload,
  type FeedPayloadMap,
  type FeedState,
} from '@shared/models/feed'
import { ProviderError } from './types'

export type Teardown = () => void

/** How a live feed hands values back. Given to `FeedTransport.stream`. */
export interface FeedSink {
  /** Replace the cached value outright. */
  push(data: FeedPayload): void
  /** Derive the next value from the cached one — a candle stream sends a single
   *  bar but subscribers want the whole series, and only the registry knows
   *  what the series currently is. Returning null means "no change". */
  patch(next: (previous: FeedPayload | null) => FeedPayload | null): void
  /** Report an upstream failure. Never throws; the registry turns this into a
   *  per-key error state so one dead feed cannot take down the workspace. */
  fail(error: unknown): void
}

/**
 * Everything venue-specific the registry needs, and nothing more.
 *
 * `stream` returning null is the signal that a key has no push feed and must be
 * polled — that is the only place the poll/stream distinction is made.
 */
export interface FeedTransport {
  stream(key: FeedKey, sink: FeedSink): Teardown | null
  /** One-shot read for the initial value and for polled refreshes. Null when a
   *  key has no snapshot form at all (a trade tape has no "current value"). */
  fetch(key: FeedKey): Promise<FeedPayload> | null
  /** Refresh cadence for a polled key. Ignored for streamed keys. */
  pollIntervalMs(key: FeedKey): Millis
}

export type FeedListener = (state: FeedState) => void

export interface RegistryOptions {
  transport: FeedTransport
  now?: () => Millis
  /** Resolution of the single shared timer. Every poll and every retry is a
   *  due-time checked on this tick, so the process holds one timer no matter
   *  how many windows are open. */
  tickMs?: Millis
  /** Retry delay after a failure: `base × 2^attempt`, capped at `retryMaxMs`. */
  retryBaseMs?: Millis
  retryMaxMs?: Millis
  /** Cap on a rolling tape, so a trades feed left open overnight does not grow
   *  without bound. */
  maxTapeLength?: number
}

interface Entry {
  key: FeedKey
  id: FeedKeyId
  refs: number
  listeners: Set<FeedListener>
  state: FeedState
  /** Set for a streamed key, null for a polled one. Doubles as the poll/stream
   *  discriminator after start. */
  teardown: Teardown | null
  streamed: boolean
  /** When the shared timer should next act on this entry: a poll for a polled
   *  key, a restart for a streamed key that failed. Null means idle. */
  dueAt: Millis | null
  retryAttempt: number
  inFlight: boolean
  disposed: boolean
}

/** A subscriber that throws is a rendering bug in one window; it must not
 *  abort a subscribe call or stop the other windows updating. */
function emit(listener: FeedListener, state: FeedState): void {
  try {
    listener(state)
  } catch {
    /* a broken listener is that window's problem, not the registry's */
  }
}

/**
 * Provider failure → the shape the renderer renders.
 *
 * `kind` is carried rather than collapsed into `retryable`. It used to be
 * collapsed, and the cost was a UI that could not tell a dead VENUE from a dead
 * SYMBOL: with the venue unreachable, six windows each said "fetch failed" and
 * nothing anywhere said the network was down, because no component could see
 * that every one of those failures was the same `network` failure.
 */
function toFeedError(error: unknown): FeedError {
  if (error instanceof ProviderError) {
    return { kind: error.kind, message: error.message, retryable: error.retryable }
  }

  // Not a ProviderError: a transport threw something it was not supposed to, or
  // a library threw its own type. `upstream` rather than `network` on purpose —
  // `network` is the one kind the renderer draws a DESK-WIDE conclusion from
  // ("the venue is unreachable"), and an unclassified throw is no evidence for
  // that claim. Better a window that says the wrong-but-narrow thing than a
  // banner that tells the user their internet is down because of a null deref
  // in a normalizer. `retryable` stays true for the reason it always was: an
  // unknown failure is more often a blip than a permanent condition, and the
  // alternative is a window that quietly gives up.
  const message = error instanceof Error ? error.message : String(error)
  return { kind: 'upstream', message, retryable: true }
}

/**
 * The registry itself.
 *
 * Every public method is safe to call at any time, including after `dispose`;
 * a window tearing down mid-flight is the normal case, not an edge case.
 */
export class SubscriptionRegistry {
  private readonly transport: FeedTransport
  private readonly now: () => Millis
  private readonly tickMs: Millis
  private readonly retryBaseMs: Millis
  private readonly retryMaxMs: Millis
  private readonly maxTapeLength: number

  private readonly entries = new Map<FeedKeyId, Entry>()
  private timer: ReturnType<typeof setInterval> | null = null
  private disposed = false

  constructor(options: RegistryOptions) {
    this.transport = options.transport
    this.now = options.now ?? (() => Date.now())
    this.tickMs = options.tickMs ?? 1_000
    this.retryBaseMs = options.retryBaseMs ?? 1_000
    this.retryMaxMs = options.retryMaxMs ?? 30_000
    this.maxTapeLength = options.maxTapeLength ?? 200
  }

  /**
   * Refcounted subscribe. The listener is called immediately and synchronously
   * with the current state — including the `loading` state of a key nobody has
   * opened before — so a window always has something to render on its first
   * frame and never has to special-case "no update yet".
   */
  subscribe(key: FeedKey, listener: FeedListener): Teardown {
    const id = feedKeyId(key)
    let entry = this.entries.get(id)
    const created = entry === undefined

    if (entry === undefined) {
      entry = {
        key,
        id,
        refs: 0,
        listeners: new Set(),
        state: { id, key, kind: key.kind, status: 'loading', data: null, error: null, ts: this.now() } as FeedState,
        teardown: null,
        streamed: false,
        dueAt: null,
        retryAttempt: 0,
        inFlight: false,
        disposed: false,
      }
      this.entries.set(id, entry)
    }

    const target = entry
    target.refs += 1
    target.listeners.add(listener)

    // Replay before starting upstream: a late subscriber must not have to wait
    // a network round-trip to see a value the process already holds.
    emit(listener, target.state)

    if (created) this.start(target)

    let active = true
    return () => {
      if (!active) return
      active = false
      target.listeners.delete(listener)
      target.refs -= 1
      // Last one out tears the upstream down. Keeping a socket open for a window
      // that closed is exactly the waste this registry exists to prevent.
      if (target.refs <= 0) this.destroy(target)
    }
  }

  /** Current state, or null if nothing is subscribed to this key. */
  getState(key: FeedKey): FeedState | null {
    return this.entries.get(feedKeyId(key))?.state ?? null
  }

  /** One-shot read that bypasses the registry entirely (MARKET_FETCH): candle
   *  backfill, funding history, anything a window wants once and never again.
   *  Deliberately uncached — caching a one-shot is how stale charts happen. */
  async fetchOnce<K extends FeedKind>(key: Extract<FeedKey, { kind: K }>): Promise<FeedPayloadMap[K]> {
    const pending = this.transport.fetch(key)
    if (pending === null) {
      throw new ProviderError('not-found', `no one-shot read for "${key.kind}"`)
    }
    return (await pending) as FeedPayloadMap[K]
  }

  /** Force an immediate restart of a failed feed — the window's Retry button.
   *  A no-op on a healthy feed, so a stray click costs nothing. */
  retry(key: FeedKey): void {
    const entry = this.entries.get(feedKeyId(key))
    if (entry === undefined || entry.state.status !== 'error') return
    entry.retryAttempt = 0
    entry.dueAt = null
    this.restart(entry)
  }

  /** Live keys, for diagnostics: this list being longer than the number of open
   *  windows means a teardown is leaking. */
  activeKeys(): FeedKeyId[] {
    return [...this.entries.keys()]
  }

  refCount(key: FeedKey): number {
    return this.entries.get(feedKeyId(key))?.refs ?? 0
  }

  dispose(): void {
    this.disposed = true
    for (const entry of [...this.entries.values()]) this.destroy(entry)
    this.stopTimer()
  }

  /* ── internals ──────────────────────────────────────────────────────── */

  private start(entry: Entry): void {
    if (this.disposed || entry.disposed) return

    const sink = this.makeSink(entry)
    let teardown: Teardown | null = null
    try {
      teardown = this.transport.stream(entry.key, sink)
    } catch (error) {
      // A transport that throws synchronously is still just a failed feed.
      this.failEntry(entry, error)
      return
    }
    entry.teardown = teardown
    entry.streamed = teardown !== null

    // Streamed keys still get one fetch: a venue push feed typically fires only
    // on change, and a quiet market would otherwise leave the window empty.
    const pending = this.transport.fetch(entry.key)
    if (pending !== null) {
      entry.inFlight = true
      pending
        .then((data) => {
          entry.inFlight = false
          if (entry.disposed) return
          sink.push(data)
        })
        .catch((error: unknown) => {
          entry.inFlight = false
          if (entry.disposed) return
          sink.fail(error)
        })
    }

    if (!entry.streamed) this.schedule(entry, this.transport.pollIntervalMs(entry.key))
  }

  private makeSink(entry: Entry): FeedSink {
    return {
      push: (data) => this.succeed(entry, data),
      patch: (next) => {
        if (entry.disposed) return
        const value = next(entry.state.data)
        if (value !== null) this.succeed(entry, value)
      },
      fail: (error) => this.failEntry(entry, error),
    }
  }

  private succeed(entry: Entry, data: FeedPayload): void {
    if (entry.disposed) return
    entry.retryAttempt = 0
    const trimmed = entry.key.kind === 'trades' ? this.trimTape(data) : data
    this.setState(entry, { status: 'live', data: trimmed, error: null, ts: this.now() })
    // A polled key that just succeeded goes back to its normal cadence; a
    // streamed key has nothing pending.
    if (!entry.streamed) this.schedule(entry, this.transport.pollIntervalMs(entry.key))
    else entry.dueAt = null
  }

  private trimTape(data: FeedPayload): FeedPayload {
    return Array.isArray(data) && data.length > this.maxTapeLength
      ? (data.slice(-this.maxTapeLength) as FeedPayload)
      : data
  }

  private failEntry(entry: Entry, error: unknown): void {
    if (entry.disposed) return
    const feedError = toFeedError(error)
    // The last good value is kept alongside the error: a window shows a stale
    // price with an error badge, which is more useful than a blank panel.
    this.setState(entry, {
      status: 'error',
      data: entry.state.data,
      error: feedError,
      ts: entry.state.ts,
    })

    if (!feedError.retryable) {
      // A bad symbol will still be bad in 30 seconds. Stop, and leave the
      // window's Retry button as the only way back.
      entry.dueAt = null
      return
    }
    const delay = Math.min(this.retryBaseMs * 2 ** entry.retryAttempt, this.retryMaxMs)
    entry.retryAttempt += 1
    this.schedule(entry, delay)
  }

  private setState(
    entry: Entry,
    patch: Pick<FeedState, 'status' | 'data' | 'error' | 'ts'>,
  ): void {
    entry.state = { ...entry.state, ...patch } as FeedState
    const snapshot = entry.state
    for (const listener of [...entry.listeners]) emit(listener, snapshot)
  }

  private schedule(entry: Entry, delayMs: Millis): void {
    entry.dueAt = this.now() + delayMs
    this.startTimer()
  }

  /** The one timer. Started on the first key that needs waking, stopped as soon
   *  as none do — "coordinated polling" is exactly this: due times on entries,
   *  not a `setInterval` per window. */
  private startTimer(): void {
    if (this.timer !== null || this.disposed) return
    this.timer = setInterval(() => this.tick(), this.tickMs)
    // Node keeps the process alive for a pending interval; a market feed is not
    // a reason for the app to refuse to quit.
    this.timer.unref?.()
  }

  private stopTimer(): void {
    if (this.timer === null) return
    clearInterval(this.timer)
    this.timer = null
  }

  private tick(): void {
    const now = this.now()
    let pending = 0

    for (const entry of this.entries.values()) {
      if (entry.dueAt === null) continue
      if (entry.dueAt > now || entry.inFlight) {
        pending += 1
        continue
      }
      entry.dueAt = null
      if (entry.state.status === 'error') this.restart(entry)
      else this.poll(entry)
      if (entry.dueAt !== null) pending += 1
    }

    if (pending === 0) this.stopTimer()
  }

  private poll(entry: Entry): void {
    const pending = this.transport.fetch(entry.key)
    if (pending === null) return
    const sink = this.makeSink(entry)
    entry.inFlight = true
    pending
      .then((data) => {
        entry.inFlight = false
        if (!entry.disposed) sink.push(data)
      })
      .catch((error: unknown) => {
        entry.inFlight = false
        if (!entry.disposed) sink.fail(error)
      })
  }

  /** Drop the upstream and open it again — used for both a retry after failure
   *  and a manual retry. Subscribers and cached data survive. */
  private restart(entry: Entry): void {
    entry.teardown?.()
    entry.teardown = null
    entry.streamed = false
    this.start(entry)
  }

  private destroy(entry: Entry): void {
    if (entry.disposed) return
    entry.disposed = true
    entry.refs = 0
    entry.listeners.clear()
    entry.dueAt = null
    entry.teardown?.()
    entry.teardown = null
    this.entries.delete(entry.id)
    if (![...this.entries.values()].some((e) => e.dueAt !== null)) this.stopTimer()
  }
}
