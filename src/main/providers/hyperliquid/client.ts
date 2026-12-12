// Transport to Hyperliquid: one REST poster and one multiplexed WebSocket.
//
// Public API only — no keys, no auth, no signing. Both halves take
// their transport by injection so every test in this folder runs offline.
//
// This module knows about HTTP and sockets. It knows nothing about FinSpace's
// models: it hands raw, schema-parsed objects to `marketData.ts`/`account.ts`,
// which call the normalizers.

import type { ZodType, ZodTypeDef } from 'zod/v3'
import { ProviderError, toProviderError } from '../types'
import { wsEnvelopeSchema } from './schemas'

export const HYPERLIQUID_REST_URL = 'https://api.hyperliquid.xyz/info'
export const HYPERLIQUID_WS_URL = 'wss://api.hyperliquid.xyz/ws'

/* ─────────────────────────────────────────────────────────────── REST ── */

export interface RestClientOptions {
  url?: string
  fetchImpl?: typeof fetch
  /** Hyperliquid is usually sub-second; anything past this is a dead request
   *  holding a window in its loading state. */
  timeoutMs?: number
}

export class HyperliquidRestClient {
  private readonly url: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: RestClientOptions = {}) {
    this.url = options.url ?? HYPERLIQUID_REST_URL
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.timeoutMs = options.timeoutMs ?? 10_000
  }

  /** POST one `info` request and parse the reply with `schema`.
   *
   *  Every Hyperliquid read is this single endpoint discriminated by `type`,
   *  so there is exactly one place where a network failure, a non-2xx, and a
   *  shape mismatch each become a typed ProviderError. */
  async info<T>(
    body: Record<string, unknown>,
    // `unknown` as the schema's INPUT type is what makes `T` bind to the parsed
    // output rather than the raw wire shape — without it every caller gets back
    // decimal strings typed as numbers.
    schema: ZodType<T, ZodTypeDef, unknown>,
    context: string,
  ): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)

    let payload: unknown
    try {
      const response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!response.ok) {
        throw new ProviderError('upstream', `${context}: HTTP ${response.status}`)
      }
      payload = await response.json()
    } catch (cause) {
      if (cause instanceof ProviderError) throw cause
      throw toProviderError('network', context, cause)
    } finally {
      clearTimeout(timer)
    }

    // An unknown coin comes back as a literal `null` with a 200, rather than an
    // error — so "not found" has to be detected here or it becomes a confusing
    // schema failure two frames later.
    if (payload === null) {
      throw new ProviderError('not-found', `${context}: no data for this request`)
    }

    const parsed = schema.safeParse(payload)
    if (!parsed.success) {
      throw new ProviderError('data', `${context}: unexpected response shape — ${parsed.error.message}`)
    }
    return parsed.data
  }
}

/* ────────────────────────────────────────────────────────── WebSocket ── */

/** The slice of a WebSocket this client uses. Narrow on purpose: tests supply a
 *  hand-written fake, and the real `ws` package is wrapped once, below. */
export interface VenueSocket {
  send(payload: string): void
  close(): void
  onOpen: (() => void) | null
  onMessage: ((payload: string) => void) | null
  onClose: (() => void) | null
  onError: ((error: unknown) => void) | null
}

export type SocketFactory = (url: string) => VenueSocket

/** A live feed on the socket. One `WsFeed` ⇒ one upstream subscription, however
 *  many FinSpace windows are watching it. */
export type WsFeed =
  | { channel: 'allMids' }
  | { channel: 'activeAssetCtx'; coin: string }
  | { channel: 'l2Book'; coin: string }
  | { channel: 'trades'; coin: string }
  | { channel: 'candle'; coin: string; interval: string }

/** Stable identity for a feed. Inbound messages are routed back to this same
 *  string by `routeMessage`, which is what makes dedupe possible at all. */
export function feedKey(feed: WsFeed): string {
  switch (feed.channel) {
    case 'allMids':
      return 'allMids'
    case 'candle':
      return `candle:${feed.coin}:${feed.interval}`
    default:
      return `${feed.channel}:${feed.coin}`
  }
}

export function feedSubscription(feed: WsFeed): Record<string, unknown> {
  switch (feed.channel) {
    case 'allMids':
      return { type: 'allMids' }
    case 'candle':
      return { type: 'candle', coin: feed.coin, interval: feed.interval }
    default:
      return { type: feed.channel, coin: feed.coin }
  }
}

function firstCoin(data: unknown): string | null {
  if (Array.isArray(data)) {
    const head: unknown = data[0]
    return firstCoin(head)
  }
  if (typeof data === 'object' && data !== null && 'coin' in data) {
    const coin = (data as { coin: unknown }).coin
    return typeof coin === 'string' ? coin : null
  }
  return null
}

/** Inbound message → the `feedKey` that asked for it.
 *
 *  Hyperliquid does not echo the subscription on a data message, so the key has
 *  to be reconstructed from the payload. Returns null for anything unroutable
 *  (`subscriptionResponse`, `pong`, a channel we never subscribed to). */
export function routeMessage(channel: string, data: unknown): string | null {
  switch (channel) {
    case 'allMids':
      return 'allMids'
    case 'candle': {
      const bar = Array.isArray(data) ? (data[0] as unknown) : data
      if (typeof bar !== 'object' || bar === null) return null
      const { s, i } = bar as { s?: unknown; i?: unknown }
      if (typeof s !== 'string' || typeof i !== 'string') return null
      return `candle:${s}:${i}`
    }
    case 'activeAssetCtx':
    case 'l2Book':
    case 'trades': {
      const coin = firstCoin(data)
      return coin === null ? null : `${channel}:${coin}`
    }
    default:
      return null
  }
}

export type FeedListener = (data: unknown) => void
export type SocketStatus = 'connecting' | 'open' | 'closed'

export interface SocketClientOptions {
  url?: string
  createSocket?: SocketFactory
  /** Hyperliquid drops a socket idle for 60s. */
  heartbeatMs?: number
  /** Reconnect delay grows `base × 2^attempt`, capped — so a venue outage backs
   *  off instead of hammering, but a blip recovers in under a second. */
  reconnectBaseMs?: number
  reconnectMaxMs?: number
  onStatus?: (status: SocketStatus) => void
}

/**
 * One socket for the whole app, multiplexing every feed.
 *
 * Refcounting lives here as well as in the registry, and deliberately so: the
 * registry dedupes FinSpace *windows*, this dedupes *feeds*, and a market
 * snapshot feed can be shared by windows the registry considers unrelated.
 */
export class HyperliquidSocketClient {
  private readonly url: string
  private readonly createSocket: SocketFactory
  private readonly heartbeatMs: number
  private readonly reconnectBaseMs: number
  private readonly reconnectMaxMs: number
  private readonly onStatus: (status: SocketStatus) => void

  private socket: VenueSocket | null = null
  private status: SocketStatus = 'closed'
  private readonly feeds = new Map<string, { feed: WsFeed; listeners: Set<FeedListener> }>()
  private reconnectAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private disposed = false

  constructor(options: SocketClientOptions = {}) {
    this.url = options.url ?? HYPERLIQUID_WS_URL
    this.createSocket = options.createSocket ?? defaultSocketFactory
    this.heartbeatMs = options.heartbeatMs ?? 30_000
    this.reconnectBaseMs = options.reconnectBaseMs ?? 500
    this.reconnectMaxMs = options.reconnectMaxMs ?? 30_000
    this.onStatus = options.onStatus ?? (() => {})
  }

  subscribe(feed: WsFeed, listener: FeedListener): () => void {
    const key = feedKey(feed)
    let entry = this.feeds.get(key)
    if (entry === undefined) {
      entry = { feed, listeners: new Set() }
      this.feeds.set(key, entry)
      this.connect()
      this.send({ method: 'subscribe', subscription: feedSubscription(feed) })
    }
    entry.listeners.add(listener)

    let active = true
    return () => {
      if (!active) return
      active = false
      const current = this.feeds.get(key)
      if (current === undefined) return
      current.listeners.delete(listener)
      if (current.listeners.size > 0) return
      this.feeds.delete(key)
      this.send({ method: 'unsubscribe', subscription: feedSubscription(feed) })
      // Nothing left to listen to: hold no socket open just to keep a count.
      if (this.feeds.size === 0) this.teardown()
    }
  }

  dispose(): void {
    this.disposed = true
    this.feeds.clear()
    this.teardown()
  }

  private connect(): void {
    if (this.disposed || this.socket !== null) return
    this.setStatus('connecting')
    const socket = this.createSocket(this.url)
    this.socket = socket

    socket.onOpen = () => {
      this.reconnectAttempt = 0
      this.setStatus('open')
      // Re-arm every feed: the exchange remembers nothing across a reconnect.
      for (const { feed } of this.feeds.values()) {
        this.send({ method: 'subscribe', subscription: feedSubscription(feed) })
      }
      this.startHeartbeat()
    }
    socket.onMessage = (payload) => this.handleMessage(payload)
    socket.onClose = () => this.handleDrop()
    // An error is always followed by a close on both `ws` and browsers, so
    // handling it here too would schedule two reconnects for one failure.
    socket.onError = () => {}
  }

  private handleMessage(payload: string): void {
    let json: unknown
    try {
      json = JSON.parse(payload)
    } catch {
      return // Untrusted input: a malformed frame is dropped, not thrown.
    }
    const envelope = wsEnvelopeSchema.safeParse(json)
    if (!envelope.success) return

    const key = routeMessage(envelope.data.channel, envelope.data.data)
    if (key === null) return
    const entry = this.feeds.get(key)
    if (entry === undefined) return
    for (const listener of entry.listeners) listener(envelope.data.data)
  }

  private handleDrop(): void {
    this.stopHeartbeat()
    this.socket = null
    this.setStatus('closed')
    if (this.disposed || this.feeds.size === 0) return

    const delay = Math.min(
      this.reconnectBaseMs * 2 ** this.reconnectAttempt,
      this.reconnectMaxMs,
    )
    this.reconnectAttempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  private send(message: Record<string, unknown>): void {
    // Dropped while reconnecting on purpose: `onOpen` replays every feed, so a
    // queue here would only duplicate those subscribes.
    if (this.socket === null || this.status !== 'open') return
    try {
      this.socket.send(JSON.stringify(message))
    } catch {
      // A send on a half-dead socket throws; `onClose` is already inbound.
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => this.send({ method: 'ping' }), this.heartbeatMs)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private teardown(): void {
    this.stopHeartbeat()
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const socket = this.socket
    this.socket = null
    this.reconnectAttempt = 0
    if (socket !== null) {
      socket.onClose = null
      socket.onMessage = null
      socket.onOpen = null
      socket.onError = null
      socket.close()
    }
    this.setStatus('closed')
  }

  private setStatus(status: SocketStatus): void {
    if (this.status === status) return
    this.status = status
    this.onStatus(status)
  }
}

/** Wraps the `ws` package into `VenueSocket`. Imported lazily so that pulling in
 *  a normalizer or the registry never drags a native-ish dependency into a test
 *  process that has no use for it. */
export const defaultSocketFactory: SocketFactory = (url) => {
  // The real socket does not exist yet when the caller gets this object, so
  // `send` buffers nothing and `close` records intent — resolving the import
  // after a `close()` must not open a socket nobody is listening to.
  let socket: import('ws').WebSocket | null = null
  let closed = false

  const adapter: VenueSocket = {
    send: (payload) => socket?.send(payload),
    close: () => {
      closed = true
      socket?.close()
    },
    onOpen: null,
    onMessage: null,
    onClose: null,
    onError: null,
  }

  void import('ws').then(({ default: WebSocketImpl }) => {
    if (closed) return
    socket = new WebSocketImpl(url)
    socket.on('open', () => adapter.onOpen?.())
    socket.on('message', (raw: unknown) => adapter.onMessage?.(String(raw)))
    socket.on('close', () => adapter.onClose?.())
    socket.on('error', (error: unknown) => adapter.onError?.(error))
  })

  return adapter
}
