// The registry is the part that has to be right: if refcounting or
// dedupe is wrong, ten BTC windows quietly become ten Hyperliquid connections
// and nothing visibly breaks until the venue rate-limits us.
//
// Transport and clock are both injected, so these tests are offline and
// deterministic — no socket, no network, no real time.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FeedKey, FeedState } from '@shared/models/feed'
import { feedKeyId } from '@shared/models/feed'
import { SubscriptionRegistry, type FeedSink, type FeedTransport, type Teardown } from './registry'
import { ProviderError } from './types'
import { asSymbol } from '@shared/primitives'

const BTC_SNAPSHOT: FeedKey = { kind: 'snapshot', symbol: asSymbol('BTC') }
const ETH_SNAPSHOT: FeedKey = { kind: 'snapshot', symbol: asSymbol('ETH') }
const BTC_15M: FeedKey = { kind: 'candles', symbol: asSymbol('BTC'), timeframe: '15m' }
const BTC_1H: FeedKey = { kind: 'candles', symbol: asSymbol('BTC'), timeframe: '1h' }
const ACCOUNT: FeedKey = { kind: 'account', address: '0x' + 'a'.repeat(40) }

/** A transport whose every effect is observable and whose every result is
 *  controllable — the point is to assert what the registry asked upstream for,
 *  not what a venue happened to reply. */
class FakeTransport implements FeedTransport {
  streamOpens: string[] = []
  streamCloses: string[] = []
  fetchCalls: string[] = []

  /** Keys with no push feed, so the registry must poll them. */
  polled = new Set<string>([feedKeyId(ACCOUNT)])
  /** Keys with no one-shot read at all (a trade tape). */
  unfetchable = new Set<string>()

  readonly sinks = new Map<string, FeedSink>()
  private results = new Map<string, () => Promise<unknown>>()

  pollMs = 10_000

  stream(key: FeedKey, sink: FeedSink): Teardown | null {
    const id = feedKeyId(key)
    this.sinks.set(id, sink)
    if (this.polled.has(id)) return null
    this.streamOpens.push(id)
    return () => {
      this.streamCloses.push(id)
    }
  }

  fetch(key: FeedKey): Promise<never> | null {
    const id = feedKeyId(key)
    if (this.unfetchable.has(id)) return null
    this.fetchCalls.push(id)
    const result = this.results.get(id) ?? (() => Promise.resolve({ id, value: 1 }))
    return result() as Promise<never>
  }

  pollIntervalMs(): number {
    return this.pollMs
  }

  /** Next fetch for this key resolves with `value`. */
  resolveWith(key: FeedKey, value: unknown): void {
    this.results.set(feedKeyId(key), () => Promise.resolve(value))
  }

  /** Next fetch for this key rejects. */
  rejectWith(key: FeedKey, error: unknown): void {
    this.results.set(feedKeyId(key), () => Promise.reject(error))
  }

  /** Push a value as if the upstream stream had. */
  push(key: FeedKey, value: unknown): void {
    this.sinks.get(feedKeyId(key))?.push(value as never)
  }

  patch(key: FeedKey, next: (previous: unknown) => unknown): void {
    this.sinks.get(feedKeyId(key))?.patch(next as never)
  }

  fail(key: FeedKey, error: unknown): void {
    this.sinks.get(feedKeyId(key))?.fail(error)
  }

  opensFor(key: FeedKey): number {
    const id = feedKeyId(key)
    return this.streamOpens.filter((s) => s === id).length
  }

  fetchesFor(key: FeedKey): number {
    const id = feedKeyId(key)
    return this.fetchCalls.filter((s) => s === id).length
  }
}

function setup(overrides: Partial<ConstructorParameters<typeof SubscriptionRegistry>[0]> = {}) {
  const transport = new FakeTransport()
  const registry = new SubscriptionRegistry({
    transport,
    tickMs: 1_000,
    retryBaseMs: 1_000,
    retryMaxMs: 16_000,
    ...overrides,
  })
  return { transport, registry }
}

/** Every listener call, so a test can assert on the sequence a window sees. */
function recorder(): FeedListenerRecorder {
  const states: FeedState[] = []
  const listener = (state: FeedState): void => {
    states.push(state)
  }
  return { states, listener, last: () => states[states.length - 1]! }
}

interface FeedListenerRecorder {
  states: FeedState[]
  listener: (state: FeedState) => void
  last: () => FeedState
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('dedupe', () => {
  it('opens exactly one upstream feed for N subscribers to the same key', async () => {
    const { transport, registry } = setup()

    const listeners = Array.from({ length: 10 }, () => recorder())
    const releases = listeners.map((r) => registry.subscribe(BTC_SNAPSHOT, r.listener))
    await vi.advanceTimersByTimeAsync(0)

    expect(transport.opensFor(BTC_SNAPSHOT)).toBe(1)
    expect(transport.fetchesFor(BTC_SNAPSHOT)).toBe(1)
    expect(registry.refCount(BTC_SNAPSHOT)).toBe(10)
    expect(registry.activeKeys()).toEqual([feedKeyId(BTC_SNAPSHOT)])

    releases.forEach((release) => release())
  })

  it('treats different symbols and timeframes as different feeds', async () => {
    const { transport, registry } = setup()

    registry.subscribe(BTC_SNAPSHOT, () => {})
    registry.subscribe(ETH_SNAPSHOT, () => {})
    registry.subscribe(BTC_15M, () => {})
    registry.subscribe(BTC_1H, () => {})
    await vi.advanceTimersByTimeAsync(0)

    expect(transport.streamOpens).toHaveLength(4)
    expect(new Set(transport.streamOpens).size).toBe(4)
  })

  it('fans one upstream value out to every subscriber', async () => {
    const { transport, registry } = setup()
    const a = recorder()
    const b = recorder()

    registry.subscribe(BTC_SNAPSHOT, a.listener)
    registry.subscribe(BTC_SNAPSHOT, b.listener)
    await vi.advanceTimersByTimeAsync(0)

    transport.push(BTC_SNAPSHOT, { price: 77_000 })

    expect(a.last().data).toEqual({ price: 77_000 })
    expect(b.last().data).toEqual({ price: 77_000 })
  })
})

describe('replay', () => {
  it('gives a brand-new subscriber a loading state synchronously', () => {
    const { registry } = setup()
    const r = recorder()

    registry.subscribe(BTC_SNAPSHOT, r.listener)

    // Synchronously, before any timer or promise has run: a window must have
    // something to render on its first frame.
    expect(r.states).toHaveLength(1)
    expect(r.last().status).toBe('loading')
    expect(r.last().data).toBeNull()
    expect(r.last().id).toBe(feedKeyId(BTC_SNAPSHOT))
  })

  it('replays the last known value to a late subscriber with no extra upstream work', async () => {
    const { transport, registry } = setup()
    registry.subscribe(BTC_SNAPSHOT, () => {})
    await vi.advanceTimersByTimeAsync(0)
    transport.push(BTC_SNAPSHOT, { price: 77_000 })

    const late = recorder()
    registry.subscribe(BTC_SNAPSHOT, late.listener)

    expect(late.states).toHaveLength(1)
    expect(late.last().status).toBe('live')
    expect(late.last().data).toEqual({ price: 77_000 })
    expect(transport.opensFor(BTC_SNAPSHOT)).toBe(1)
    expect(transport.fetchesFor(BTC_SNAPSHOT)).toBe(1)
  })

  it('seeds a streamed feed from the initial fetch, so a quiet market still renders', async () => {
    const { transport, registry } = setup()
    transport.resolveWith(BTC_SNAPSHOT, { price: 1 })
    const r = recorder()

    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    expect(r.last().status).toBe('live')
    expect(r.last().data).toEqual({ price: 1 })
  })
})

describe('teardown', () => {
  it('holds the feed open while any subscriber remains', async () => {
    const { transport, registry } = setup()
    const releases = Array.from({ length: 3 }, () => registry.subscribe(BTC_SNAPSHOT, () => {}))
    await vi.advanceTimersByTimeAsync(0)

    releases[0]!()
    releases[1]!()

    expect(transport.streamCloses).toHaveLength(0)
    expect(registry.refCount(BTC_SNAPSHOT)).toBe(1)
  })

  it('tears the upstream down on the last unsubscribe', async () => {
    const { transport, registry } = setup()
    const release = registry.subscribe(BTC_SNAPSHOT, () => {})
    await vi.advanceTimersByTimeAsync(0)

    release()

    expect(transport.streamCloses).toEqual([feedKeyId(BTC_SNAPSHOT)])
    expect(registry.activeKeys()).toEqual([])
    expect(registry.getState(BTC_SNAPSHOT)).toBeNull()
  })

  it('ignores a double unsubscribe rather than dropping someone else’s ref', async () => {
    const { transport, registry } = setup()
    const first = registry.subscribe(BTC_SNAPSHOT, () => {})
    const second = registry.subscribe(BTC_SNAPSHOT, () => {})
    await vi.advanceTimersByTimeAsync(0)

    first()
    first()

    expect(registry.refCount(BTC_SNAPSHOT)).toBe(1)
    expect(transport.streamCloses).toHaveLength(0)
    second()
  })

  it('opens a fresh feed when a torn-down key is subscribed again', async () => {
    const { transport, registry } = setup()
    registry.subscribe(BTC_SNAPSHOT, () => {})()
    const r = recorder()

    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    expect(transport.opensFor(BTC_SNAPSHOT)).toBe(2)
    // The cache went with the feed: nothing stale is replayed.
    expect(r.states[0]!.status).toBe('loading')
  })

  it('does not emit to a subscriber that left while a fetch was in flight', async () => {
    const { transport, registry } = setup()
    let settle: (value: never) => void = () => {}
    transport.fetch = (key) => {
      transport.fetchCalls.push(feedKeyId(key))
      return new Promise<never>((resolve) => {
        settle = resolve
      })
    }

    const r = recorder()
    const release = registry.subscribe(BTC_SNAPSHOT, r.listener)
    const before = r.states.length

    // The window closes before the venue replies — the common case on a fast
    // symbol switch, and the one that leaks if `disposed` is not checked.
    release()
    settle({ price: 1 } as never)
    await vi.advanceTimersByTimeAsync(0)

    expect(r.states).toHaveLength(before)
  })

  it('dispose closes every feed and stops the shared timer', async () => {
    const { transport, registry } = setup()
    registry.subscribe(BTC_SNAPSHOT, () => {})
    registry.subscribe(ACCOUNT, () => {})
    await vi.advanceTimersByTimeAsync(0)

    registry.dispose()

    expect(transport.streamCloses).toContain(feedKeyId(BTC_SNAPSHOT))
    expect(registry.activeKeys()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('coordinated polling', () => {
  it('polls a key with no stream, on the transport’s cadence', async () => {
    const { transport, registry } = setup()
    registry.subscribe(ACCOUNT, () => {})
    await vi.advanceTimersByTimeAsync(0)

    expect(transport.opensFor(ACCOUNT)).toBe(0)
    expect(transport.fetchesFor(ACCOUNT)).toBe(1)

    await vi.advanceTimersByTimeAsync(transport.pollMs)
    expect(transport.fetchesFor(ACCOUNT)).toBe(2)

    await vi.advanceTimersByTimeAsync(transport.pollMs)
    expect(transport.fetchesFor(ACCOUNT)).toBe(3)
  })

  it('drives every polled key from ONE timer, not one per key', async () => {
    const spy = vi.spyOn(globalThis, 'setInterval')
    const { transport, registry } = setup()
    transport.polled.add(feedKeyId(BTC_SNAPSHOT))
    transport.polled.add(feedKeyId(ETH_SNAPSHOT))

    registry.subscribe(ACCOUNT, () => {})
    registry.subscribe(BTC_SNAPSHOT, () => {})
    registry.subscribe(ETH_SNAPSHOT, () => {})
    await vi.advanceTimersByTimeAsync(0)

    expect(spy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(transport.pollMs)
    expect(transport.fetchesFor(ACCOUNT)).toBe(2)
    expect(transport.fetchesFor(BTC_SNAPSHOT)).toBe(2)
    expect(transport.fetchesFor(ETH_SNAPSHOT)).toBe(2)
    spy.mockRestore()
  })

  it('stops the timer once nothing needs waking', async () => {
    const { registry } = setup()
    const release = registry.subscribe(ACCOUNT, () => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)

    release()
    await vi.advanceTimersByTimeAsync(2_000)

    expect(vi.getTimerCount()).toBe(0)
  })

  it('never runs two polls at once for the same key', async () => {
    const { transport, registry } = setup()
    let release: (value: unknown) => void = () => {}
    transport.resolveWith(ACCOUNT, undefined)
    transport.rejectWith(ACCOUNT, undefined)
    // Replace the result with a promise that stays pending until we say so.
    Object.assign(transport, {
      fetch(key: FeedKey) {
        transport.fetchCalls.push(feedKeyId(key))
        return new Promise((resolve) => {
          release = resolve
        })
      },
    })

    registry.subscribe(ACCOUNT, () => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.fetchesFor(ACCOUNT)).toBe(1)

    // Several poll windows pass while the first request is still outstanding.
    await vi.advanceTimersByTimeAsync(transport.pollMs * 3)
    expect(transport.fetchesFor(ACCOUNT)).toBe(1)

    release({ ok: true })
  })

  it('leaves a key with no one-shot read to its stream alone', async () => {
    const { transport, registry } = setup()
    const tape: FeedKey = { kind: 'trades', symbol: asSymbol('BTC') }
    transport.unfetchable.add(feedKeyId(tape))
    const r = recorder()

    registry.subscribe(tape, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    expect(transport.fetchesFor(tape)).toBe(0)
    expect(transport.opensFor(tape)).toBe(1)
    expect(r.last().status).toBe('loading')
  })
})

describe('errors and retry', () => {
  it('turns an upstream failure into per-key error state instead of throwing', async () => {
    const { transport, registry } = setup()
    transport.rejectWith(BTC_SNAPSHOT, new ProviderError('network', 'socket reset'))
    const r = recorder()

    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    expect(r.last().status).toBe('error')
    expect(r.last().error?.message).toContain('socket reset')
    expect(r.last().error?.retryable).toBe(true)
  })

  it('leaves other feeds untouched when one dies', async () => {
    const { transport, registry } = setup()
    transport.rejectWith(BTC_SNAPSHOT, new ProviderError('network', 'down'))
    transport.resolveWith(ETH_SNAPSHOT, { price: 2 })
    const btc = recorder()
    const eth = recorder()

    registry.subscribe(BTC_SNAPSHOT, btc.listener)
    registry.subscribe(ETH_SNAPSHOT, eth.listener)
    await vi.advanceTimersByTimeAsync(0)

    expect(btc.last().status).toBe('error')
    expect(eth.last().status).toBe('live')
  })

  it('keeps the last good value behind the error, so a window shows stale not blank', async () => {
    const { transport, registry } = setup()
    const r = recorder()
    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)
    transport.push(BTC_SNAPSHOT, { price: 77_000 })

    transport.fail(BTC_SNAPSHOT, new ProviderError('network', 'dropped'))

    expect(r.last().status).toBe('error')
    expect(r.last().data).toEqual({ price: 77_000 })
  })

  it('retries a retryable failure with exponential backoff', async () => {
    const { transport, registry } = setup()
    transport.rejectWith(BTC_SNAPSHOT, new ProviderError('network', 'down'))
    registry.subscribe(BTC_SNAPSHOT, () => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.fetchesFor(BTC_SNAPSHOT)).toBe(1)

    // base 1s
    await vi.advanceTimersByTimeAsync(1_000)
    expect(transport.fetchesFor(BTC_SNAPSHOT)).toBe(2)

    // then 2s — still quiet at 1s
    await vi.advanceTimersByTimeAsync(1_000)
    expect(transport.fetchesFor(BTC_SNAPSHOT)).toBe(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(transport.fetchesFor(BTC_SNAPSHOT)).toBe(3)

    // then 4s
    await vi.advanceTimersByTimeAsync(3_000)
    expect(transport.fetchesFor(BTC_SNAPSHOT)).toBe(3)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(transport.fetchesFor(BTC_SNAPSHOT)).toBe(4)
  })

  it('caps the backoff so a long outage retries at a steady rate', async () => {
    const { transport, registry } = setup({ retryBaseMs: 1_000, retryMaxMs: 4_000 })
    transport.rejectWith(BTC_SNAPSHOT, new ProviderError('network', 'down'))
    registry.subscribe(BTC_SNAPSHOT, () => {})
    await vi.advanceTimersByTimeAsync(0)

    await vi.advanceTimersByTimeAsync(60_000)
    const afterMinute = transport.fetchesFor(BTC_SNAPSHOT)

    await vi.advanceTimersByTimeAsync(60_000)
    const afterTwo = transport.fetchesFor(BTC_SNAPSHOT)

    // 60s at a 4s cap is ~15 attempts; the second minute must match the first.
    expect(afterTwo - afterMinute).toBeGreaterThanOrEqual(14)
    expect(afterTwo - afterMinute).toBeLessThanOrEqual(16)
  })

  it('recovers to live and resets the backoff after a successful retry', async () => {
    const { transport, registry } = setup()
    transport.rejectWith(BTC_SNAPSHOT, new ProviderError('network', 'down'))
    const r = recorder()
    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    transport.resolveWith(BTC_SNAPSHOT, { price: 5 })
    await vi.advanceTimersByTimeAsync(1_000)

    expect(r.last().status).toBe('live')
    expect(r.last().data).toEqual({ price: 5 })
    expect(r.last().error).toBeNull()
  })

  it('does not retry a failure that retrying cannot fix', async () => {
    const { transport, registry } = setup()
    transport.rejectWith(BTC_SNAPSHOT, new ProviderError('data', 'unsupported coin'))
    const r = recorder()
    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    await vi.advanceTimersByTimeAsync(60_000)

    expect(r.last().error?.retryable).toBe(false)
    expect(transport.fetchesFor(BTC_SNAPSHOT)).toBe(1)
  })

  it('retry() reopens a dead feed on demand', async () => {
    const { transport, registry } = setup()
    transport.rejectWith(BTC_SNAPSHOT, new ProviderError('data', 'unsupported coin'))
    const r = recorder()
    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    transport.resolveWith(BTC_SNAPSHOT, { price: 9 })
    registry.retry(BTC_SNAPSHOT)
    await vi.advanceTimersByTimeAsync(0)

    expect(r.last().status).toBe('live')
    expect(transport.opensFor(BTC_SNAPSHOT)).toBe(2)
    expect(transport.streamCloses).toContain(feedKeyId(BTC_SNAPSHOT))
  })

  it('retry() on a healthy feed changes nothing', async () => {
    const { transport, registry } = setup()
    registry.subscribe(BTC_SNAPSHOT, () => {})
    await vi.advanceTimersByTimeAsync(0)

    registry.retry(BTC_SNAPSHOT)
    registry.retry(ETH_SNAPSHOT)

    expect(transport.opensFor(BTC_SNAPSHOT)).toBe(1)
    expect(transport.streamCloses).toHaveLength(0)
  })

  it('keeps updating the other subscribers when one listener throws', async () => {
    const { transport, registry } = setup()
    const good = recorder()
    registry.subscribe(BTC_SNAPSHOT, () => {
      throw new Error('render blew up')
    })
    registry.subscribe(BTC_SNAPSHOT, good.listener)
    await vi.advanceTimersByTimeAsync(0)

    transport.push(BTC_SNAPSHOT, { price: 3 })

    expect(good.last().data).toEqual({ price: 3 })
  })

  it('survives a transport that throws while opening a stream', async () => {
    const { transport, registry } = setup()
    transport.stream = () => {
      throw new Error('socket factory exploded')
    }
    const r = recorder()

    registry.subscribe(BTC_SNAPSHOT, r.listener)

    expect(r.last().status).toBe('error')
    expect(r.last().error?.message).toContain('socket factory exploded')
  })
})

/* The `kind` on an error is the renderer's only way to tell a dead VENUE from a
   dead SYMBOL. It used to be dropped here — `retryable` was all that survived
   the trip — and the visible cost was six windows saying "fetch failed" during
   an outage with nothing anywhere saying the network was down. */
describe('error kind survives the registry', () => {
  it('carries the kind a provider chose', async () => {
    const { transport, registry } = setup()
    transport.rejectWith(BTC_SNAPSHOT, new ProviderError('network', 'no route to host'))
    const r = recorder()

    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    expect(r.last().error?.kind).toBe('network')
  })

  it('keeps a symbol failure distinguishable from a venue failure', async () => {
    const { transport, registry } = setup()
    transport.rejectWith(BTC_SNAPSHOT, new ProviderError('not-found', 'no data for this request'))
    transport.rejectWith(ETH_SNAPSHOT, new ProviderError('network', 'fetch failed'))
    const btc = recorder()
    const eth = recorder()

    registry.subscribe(BTC_SNAPSHOT, btc.listener)
    registry.subscribe(ETH_SNAPSHOT, eth.listener)
    await vi.advanceTimersByTimeAsync(0)

    // Same status, same shape, different claim about the world — which is the
    // whole point of carrying the kind.
    expect(btc.last().error?.kind).toBe('not-found')
    expect(eth.last().error?.kind).toBe('network')
  })

  it('reports an unclassified throw as upstream, not as network', async () => {
    const { transport, registry } = setup()
    // Something threw that the provider layer never classified — a bug in a
    // transport, a library throwing its own type. It must not be reported as
    // `network`, because `network` is what the renderer turns into a desk-wide
    // "the venue is unreachable", and a null deref in a normalizer is no
    // evidence for that.
    transport.rejectWith(BTC_SNAPSHOT, new TypeError('cannot read properties of undefined'))
    const r = recorder()

    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    expect(r.last().error?.kind).toBe('upstream')
    expect(r.last().error?.retryable).toBe(true)
    expect(r.last().error?.message).toContain('cannot read properties of undefined')
  })

  it('reports a non-Error throw as upstream too', async () => {
    const { transport, registry } = setup()
    transport.rejectWith(BTC_SNAPSHOT, 'just a string')
    const r = recorder()

    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    expect(r.last().error?.kind).toBe('upstream')
    expect(r.last().error?.message).toBe('just a string')
  })

  it('carries the kind on a stream failure as well as a fetch failure', async () => {
    const { transport, registry } = setup()
    const r = recorder()
    registry.subscribe(BTC_SNAPSHOT, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    transport.fail(BTC_SNAPSHOT, new ProviderError('network', 'socket gone'))

    expect(r.last().error?.kind).toBe('network')
  })
})

describe('patch', () => {
  it('derives the next value from the cached one', async () => {
    const { transport, registry } = setup()
    const r = recorder()
    transport.resolveWith(BTC_15M, [{ time: 1, close: 10 }])
    registry.subscribe(BTC_15M, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    transport.patch(BTC_15M, (previous) => [
      ...(previous as { time: number }[]),
      { time: 2, close: 11 },
    ])

    expect(r.last().data).toEqual([
      { time: 1, close: 10 },
      { time: 2, close: 11 },
    ])
  })

  it('treats a null patch as no change and emits nothing', async () => {
    const { transport, registry } = setup()
    const r = recorder()
    registry.subscribe(BTC_15M, r.listener)
    await vi.advanceTimersByTimeAsync(0)
    const before = r.states.length

    transport.patch(BTC_15M, () => null)

    expect(r.states).toHaveLength(before)
  })

  it('caps a rolling tape so an all-day trades window cannot grow unbounded', async () => {
    const tape: FeedKey = { kind: 'trades', symbol: asSymbol('BTC') }
    const { transport, registry } = setup({ maxTapeLength: 5 })
    transport.unfetchable.add(feedKeyId(tape))
    const r = recorder()
    registry.subscribe(tape, r.listener)
    await vi.advanceTimersByTimeAsync(0)

    transport.push(tape, Array.from({ length: 50 }, (_, i) => ({ id: i })))

    const data = r.last().data as unknown as { id: number }[]
    expect(data).toHaveLength(5)
    expect(data[data.length - 1]).toEqual({ id: 49 })
  })
})

describe('fetchOnce', () => {
  it('bypasses the registry entirely — no feed, no ref, no cache', async () => {
    const { transport, registry } = setup()
    transport.resolveWith(BTC_15M, [{ time: 1 }])

    const candles = await registry.fetchOnce(BTC_15M)

    expect(candles).toEqual([{ time: 1 }])
    expect(registry.activeKeys()).toEqual([])
    expect(transport.opensFor(BTC_15M)).toBe(0)
  })

  it('rejects for a key the venue has no one-shot read for', async () => {
    const tape: FeedKey = { kind: 'trades', symbol: asSymbol('BTC') }
    const { transport, registry } = setup()
    transport.unfetchable.add(feedKeyId(tape))

    await expect(registry.fetchOnce(tape)).rejects.toThrow(ProviderError)
  })
})
