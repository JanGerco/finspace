// REST error mapping and socket multiplexing. Both halves take their transport
// by injection, so nothing here touches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod/v3'
import {
  HyperliquidRestClient,
  HyperliquidSocketClient,
  feedKey,
  feedSubscription,
  routeMessage,
  type VenueSocket,
} from './client'
import { ProviderError } from '../types'

const schema = z.object({ ok: z.literal(true) })

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

describe('HyperliquidRestClient', () => {
  it('posts a JSON info request to the configured endpoint', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }))
    const client = new HyperliquidRestClient({ url: 'https://example.test/info', fetchImpl })

    await client.info({ type: 'meta' }, schema, 'meta')

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://example.test/info')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ type: 'meta' })
  })

  it('maps a transport failure to a retryable network error', async () => {
    const client = new HyperliquidRestClient({
      fetchImpl: async () => {
        throw new Error('ECONNRESET')
      },
    })

    const error = await client.info({}, schema, 'meta').catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ProviderError)
    expect((error as ProviderError).kind).toBe('network')
    expect((error as ProviderError).retryable).toBe(true)
  })

  it('maps a non-2xx to a retryable upstream error', async () => {
    const client = new HyperliquidRestClient({ fetchImpl: async () => jsonResponse({}, 503) })

    const error = await client.info({}, schema, 'meta').catch((e: unknown) => e)

    expect((error as ProviderError).kind).toBe('upstream')
    expect((error as ProviderError).message).toContain('503')
  })

  it('reads Hyperliquid’s 200-with-null as not-found rather than a schema failure', async () => {
    // An unknown coin returns a literal `null` with a 200 — the reply for
    // `{"type":"l2Book","coin":"NOPECOIN"}`.
    const client = new HyperliquidRestClient({ fetchImpl: async () => jsonResponse(null) })

    const error = await client.info({}, schema, 'order book').catch((e: unknown) => e)

    expect((error as ProviderError).kind).toBe('not-found')
    expect((error as ProviderError).retryable).toBe(false)
  })

  it('treats an unexpected shape as a data error that retrying will not fix', async () => {
    const client = new HyperliquidRestClient({ fetchImpl: async () => jsonResponse({ ok: 'no' }) })

    const error = await client.info({}, schema, 'meta').catch((e: unknown) => e)

    expect((error as ProviderError).kind).toBe('data')
    expect((error as ProviderError).retryable).toBe(false)
  })

  it('aborts a request that outlives the timeout', async () => {
    vi.useFakeTimers()
    const client = new HyperliquidRestClient({
      timeoutMs: 100,
      fetchImpl: ((_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })) as unknown as typeof fetch,
    })

    const pending = client.info({}, schema, 'meta').catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(200)

    expect(((await pending) as ProviderError).kind).toBe('network')
    vi.useRealTimers()
  })
})

/** A socket whose open/close/message are driven by the test. */
class FakeSocket implements VenueSocket {
  sent: string[] = []
  closed = false
  onOpen: (() => void) | null = null
  onMessage: ((payload: string) => void) | null = null
  onClose: (() => void) | null = null
  onError: ((error: unknown) => void) | null = null

  send(payload: string): void {
    this.sent.push(payload)
  }

  close(): void {
    this.closed = true
  }

  open(): void {
    this.onOpen?.()
  }

  drop(): void {
    this.onClose?.()
  }

  deliver(channel: string, data: unknown): void {
    this.onMessage?.(JSON.stringify({ channel, data }))
  }

  subscriptions(): unknown[] {
    return this.sent.map((s) => JSON.parse(s)).filter((m) => m.method === 'subscribe')
  }
}

function socketHarness(options: Partial<ConstructorParameters<typeof HyperliquidSocketClient>[0]> = {}) {
  const sockets: FakeSocket[] = []
  const client = new HyperliquidSocketClient({
    createSocket: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket
    },
    reconnectBaseMs: 100,
    reconnectMaxMs: 1_000,
    heartbeatMs: 1_000,
    ...options,
  })
  return { client, sockets, current: () => sockets[sockets.length - 1]! }
}

describe('feed identity', () => {
  it('keys candles by symbol and interval so two timeframes are two feeds', () => {
    expect(feedKey({ channel: 'candle', coin: 'BTC', interval: '15m' })).toBe('candle:BTC:15m')
    expect(feedKey({ channel: 'candle', coin: 'BTC', interval: '1h' })).toBe('candle:BTC:1h')
    expect(feedKey({ channel: 'l2Book', coin: 'BTC' })).toBe('l2Book:BTC')
    expect(feedKey({ channel: 'allMids' })).toBe('allMids')
  })

  it('builds the subscription payload the exchange expects', () => {
    expect(feedSubscription({ channel: 'activeAssetCtx', coin: 'ETH' })).toEqual({
      type: 'activeAssetCtx',
      coin: 'ETH',
    })
    expect(feedSubscription({ channel: 'candle', coin: 'ETH', interval: '1m' })).toEqual({
      type: 'candle',
      coin: 'ETH',
      interval: '1m',
    })
  })

  it('routes an inbound message back to the feed that asked for it', () => {
    // Hyperliquid does not echo the subscription, so the key is reconstructed
    // from the payload — the reason `routeMessage` exists at all.
    expect(routeMessage('activeAssetCtx', { coin: 'BTC', ctx: {} })).toBe('activeAssetCtx:BTC')
    expect(routeMessage('l2Book', { coin: 'SOL', levels: [[], []] })).toBe('l2Book:SOL')
    expect(routeMessage('trades', [{ coin: 'ETH' }])).toBe('trades:ETH')
    expect(routeMessage('candle', { s: 'BTC', i: '15m' })).toBe('candle:BTC:15m')
    expect(routeMessage('candle', [{ s: 'BTC', i: '15m' }])).toBe('candle:BTC:15m')
    expect(routeMessage('allMids', { mids: {} })).toBe('allMids')
  })

  it('ignores frames it cannot route', () => {
    expect(routeMessage('subscriptionResponse', {})).toBeNull()
    expect(routeMessage('pong', undefined)).toBeNull()
    expect(routeMessage('trades', [])).toBeNull()
  })
})

describe('HyperliquidSocketClient', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens one socket and one subscription for repeated subscribers to a feed', () => {
    const { client, sockets, current } = socketHarness()
    const seen: unknown[] = []

    client.subscribe({ channel: 'l2Book', coin: 'BTC' }, (d) => seen.push(d))
    client.subscribe({ channel: 'l2Book', coin: 'BTC' }, (d) => seen.push(d))
    current().open()

    expect(sockets).toHaveLength(1)
    expect(current().subscriptions()).toHaveLength(1)

    current().deliver('l2Book', { coin: 'BTC', levels: [[], []] })
    expect(seen).toHaveLength(2)
  })

  it('delivers each feed only to its own listeners', () => {
    const { client, current } = socketHarness()
    const btc: unknown[] = []
    const eth: unknown[] = []

    client.subscribe({ channel: 'activeAssetCtx', coin: 'BTC' }, (d) => btc.push(d))
    client.subscribe({ channel: 'activeAssetCtx', coin: 'ETH' }, (d) => eth.push(d))
    current().open()

    current().deliver('activeAssetCtx', { coin: 'BTC', ctx: {} })

    expect(btc).toHaveLength(1)
    expect(eth).toHaveLength(0)
  })

  it('unsubscribes upstream and closes the socket when the last listener leaves', () => {
    const { client, current } = socketHarness()
    const off = client.subscribe({ channel: 'trades', coin: 'BTC' }, () => {})
    current().open()

    off()

    const messages = current().sent.map((s) => JSON.parse(s))
    expect(messages.some((m) => m.method === 'unsubscribe')).toBe(true)
    expect(current().closed).toBe(true)
  })

  it('re-arms every feed after a reconnect, because the exchange remembers none', async () => {
    const { client, sockets, current } = socketHarness()
    client.subscribe({ channel: 'l2Book', coin: 'BTC' }, () => {})
    client.subscribe({ channel: 'candle', coin: 'ETH', interval: '1h' }, () => {})
    current().open()
    expect(current().subscriptions()).toHaveLength(2)

    current().drop()
    await vi.advanceTimersByTimeAsync(100)
    expect(sockets).toHaveLength(2)
    current().open()

    expect(current().subscriptions()).toHaveLength(2)
  })

  it('backs off exponentially across repeated failures', async () => {
    const { client, sockets, current } = socketHarness()
    client.subscribe({ channel: 'l2Book', coin: 'BTC' }, () => {})
    current().open()

    current().drop()
    await vi.advanceTimersByTimeAsync(99)
    expect(sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(2)

    // Second failure waits twice as long.
    current().drop()
    await vi.advanceTimersByTimeAsync(150)
    expect(sockets).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(50)
    expect(sockets).toHaveLength(3)
  })

  it('stops reconnecting once nothing is subscribed', async () => {
    const { client, sockets, current } = socketHarness()
    const off = client.subscribe({ channel: 'l2Book', coin: 'BTC' }, () => {})
    current().open()
    off()

    current().drop()
    await vi.advanceTimersByTimeAsync(5_000)

    expect(sockets).toHaveLength(1)
  })

  it('pings on an interval, because an idle socket is dropped at 60s', async () => {
    const { client, current } = socketHarness({ heartbeatMs: 1_000 })
    client.subscribe({ channel: 'l2Book', coin: 'BTC' }, () => {})
    current().open()

    await vi.advanceTimersByTimeAsync(3_000)

    const pings = current().sent.map((s) => JSON.parse(s)).filter((m) => m.method === 'ping')
    expect(pings.length).toBeGreaterThanOrEqual(3)
  })

  it('drops a malformed frame instead of throwing into the socket callback', () => {
    const { client, current } = socketHarness()
    client.subscribe({ channel: 'l2Book', coin: 'BTC' }, () => {})
    current().open()

    expect(() => current().onMessage?.('not json')).not.toThrow()
    expect(() => current().onMessage?.('{"nope":1}')).not.toThrow()
  })

  it('dispose closes the socket and stops the heartbeat', async () => {
    const { client, current } = socketHarness()
    client.subscribe({ channel: 'l2Book', coin: 'BTC' }, () => {})
    current().open()

    client.dispose()

    expect(current().closed).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(vi.getTimerCount()).toBe(0)
  })
})
