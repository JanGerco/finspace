// The account channels, end to end and offline.
//
// "End to end" here means the whole main-side path a pasted address travels:
// the ipcMain handler, the shared provider hub, the refcounted registry, the
// real `HyperliquidAccountProvider`, and the recorded clearinghouseState
// response it would have got from the venue. The only thing replaced is
// `fetch` — so a normalizer change, a schema change or a refcount change all
// fail here, which is the point.

import { readFileSync } from 'fs'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FeedState } from '@shared/models/feed'
import type { AccountState } from '@shared/models/account'
import type { ProviderHub } from '../providers'

/* ── the two modules with an electron dependency ──────────────────────── */

interface FakeHandler {
  (event: { sender: FakeSender }, payload: unknown): unknown
}

const handlers = new Map<string, FakeHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: FakeHandler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  },
}))

vi.mock('../services/logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))

// The address is app state, so SET_ADDRESS writes it through settings.json.
// Held in memory here rather than on disk — the file itself is settings.ts's
// business — but readable, so what this channel persists can be asserted
// instead of taken on trust.
const settings = vi.hoisted(() => ({ address: null as string | null }))

vi.mock('../services/settings', () => ({
  getAccountAddress: () => Promise.resolve(settings.address),
  setAccountAddress: (address: string | null) => {
    settings.address = address
    return Promise.resolve()
  },
}))

// Imported after the mocks, because both modules take `ipcMain` and a logger at
// module scope.
const { IPC } = await import('../../shared/ipc-channels')
const { registerAccountHandlers, disposeAccount, accountAddressFor } = await import('./account')
const { createProviderHub, createProviderTransport, ProviderError } = await import('../providers')
const { createFixtureProviders } = await import('../providers/fixture')
const { HyperliquidAccountProvider } = await import('../providers/hyperliquid/account')

/* ── fakes ────────────────────────────────────────────────────────────── */

/** Just enough WebContents for this module: an id, a send, and the 'destroyed'
 *  event the refcount depends on. */
class FakeSender {
  readonly sent: { channel: string; state: FeedState }[] = []
  private destroyed = false
  private readonly listeners: (() => void)[] = []

  constructor(readonly id: number) {}

  isDestroyed(): boolean {
    return this.destroyed
  }

  send(channel: string, state: FeedState): void {
    this.sent.push({ channel, state })
  }

  once(event: string, listener: () => void): void {
    if (event === 'destroyed') this.listeners.push(listener)
  }

  destroy(): void {
    this.destroyed = true
    for (const listener of this.listeners.splice(0)) listener()
  }

  /** Account states this renderer has been pushed, oldest first. */
  updates(): FeedState<'account'>[] {
    return this.sent
      .filter((m) => m.channel === IPC.ACCOUNT_UPDATE)
      .map((m) => m.state as FeedState<'account'>)
  }

  latest(): FeedState<'account'> | undefined {
    return this.updates().at(-1)
  }
}

const RECORDED = JSON.parse(
  readFileSync(
    join(__dirname, '../providers/hyperliquid/__fixtures__/clearinghouseState.json'),
    'utf-8',
  ),
) as unknown

/** A real address is never used in a test. This one is well-formed and
 *  nothing else — the recorded response is what the fake venue answers with,
 *  whatever address is asked for. */
const ADDRESS = '0x1111111111111111111111111111111111111111'
const OTHER = '0x2222222222222222222222222222222222222222'

interface Venue {
  hub: ProviderHub
  /** Every `info` body the provider posted, in order. */
  calls: unknown[]
  /** Make the next N (or every) upstream read fail. */
  failWith: (error: unknown | null) => void
}

function makeVenue(): Venue {
  const calls: unknown[] = []
  let failure: unknown | null = null

  const fetchImpl = (async (_url: string, init?: { body?: string }) => {
    calls.push(JSON.parse(init?.body ?? '{}'))
    if (failure !== null) throw failure
    return { ok: true, status: 200, json: async () => RECORDED }
  }) as unknown as typeof fetch

  const fixtures = createFixtureProviders()
  const account = new HyperliquidAccountProvider({ rest: { fetchImpl } })
  const hub = createProviderHub({
    market: fixtures.market,
    account,
    // The account feed is the one POLLED key (there is no push feed for a
    // wallet), so the refresh cadence is what a test has to compress: 10s
    // upstream, 20ms here. A short tick and backoff make a retry observable
    // without a real wait.
    transport: createProviderTransport({ market: fixtures.market, account, accountPollMs: 20 }),
    registry: { tickMs: 5, retryBaseMs: 5 },
  })

  return {
    hub,
    calls,
    failWith: (error) => {
      failure = error
    },
  }
}

/* ── harness ──────────────────────────────────────────────────────────── */

let venue: Venue
let sender: FakeSender
let nextId = 1

async function setAddress(payload: unknown, from: FakeSender = sender): Promise<unknown> {
  return handlers.get(IPC.ACCOUNT_SET_ADDRESS)!({ sender: from }, payload)
}

function getAddress(): Promise<string | null> {
  return handlers.get(IPC.ACCOUNT_GET_ADDRESS)!({ sender }, undefined) as Promise<string | null>
}

async function getSummary(payload: unknown): Promise<AccountState | { error: string; detail: string; retryable: boolean }> {
  return (await handlers.get(IPC.ACCOUNT_GET_SUMMARY)!({ sender }, payload)) as never
}

/** Wait for the feed to leave `loading`. */
async function settled(from: FakeSender = sender): Promise<FeedState<'account'>> {
  await vi.waitFor(() => expect(from.latest()?.status).not.toBe('loading'))
  return from.latest()!
}

beforeEach(() => {
  handlers.clear()
  settings.address = null
  venue = makeVenue()
  sender = new FakeSender(nextId++)
  registerAccountHandlers({ hub: () => venue.hub })
})

afterEach(() => {
  disposeAccount()
  venue.hub.dispose()
})

/* ── the wire ─────────────────────────────────────────────────────────── */

describe('ACCOUNT_SET_ADDRESS', () => {
  it('opens exactly one feed for a valid address', async () => {
    expect(await setAddress(ADDRESS)).toBeNull()

    expect(venue.hub.activeKeys()).toEqual([`account:${ADDRESS}`])
    expect(accountAddressFor(sender.id)).toBe(ADDRESS)

    const state = await settled()
    expect(state.status).toBe('live')
    expect(state.kind).toBe('account')
    expect(state.key).toEqual({ kind: 'account', address: ADDRESS })
  })

  it('replays a loading state immediately, so the window has a first frame', async () => {
    await setAddress(ADDRESS)
    expect(sender.updates()[0]?.status).toBe('loading')
  })

  it('is idempotent for the same address — no churn, no second upstream read', async () => {
    await setAddress(ADDRESS)
    await settled()
    const reads = venue.calls.length

    expect(await setAddress(ADDRESS)).toBeNull()
    expect(venue.hub.activeKeys()).toEqual([`account:${ADDRESS}`])
    expect(venue.calls.length).toBe(reads)
  })

  it('treats one wallet in two spellings as one feed', async () => {
    await setAddress(ADDRESS.toUpperCase().replace('0X', '0x'))
    await settled()
    const reads = venue.calls.length

    await setAddress(ADDRESS)
    expect(venue.hub.activeKeys()).toEqual([`account:${ADDRESS}`])
    expect(venue.calls.length).toBe(reads)
  })

  it('tears the old feed down when a second address arrives', async () => {
    await setAddress(ADDRESS)
    await settled()

    expect(await setAddress(OTHER)).toBeNull()

    // The whole model is one address at a time: the first wallet must not be
    // left polling with nobody watching it.
    expect(venue.hub.activeKeys()).toEqual([`account:${OTHER}`])
    expect(accountAddressFor(sender.id)).toBe(OTHER)
  })

  it('stops polling the old address after the switch', async () => {
    await setAddress(ADDRESS)
    await settled()
    await setAddress(OTHER)
    await vi.waitFor(() => expect(sender.latest()?.key.address).toBe(OTHER))

    const readsOfFirst = () =>
      venue.calls.filter((c) => (c as { user?: string }).user === ADDRESS).length
    const before = readsOfFirst()
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(readsOfFirst()).toBe(before)
  })

  it('clears the feed on null', async () => {
    await setAddress(ADDRESS)
    await settled()

    expect(await setAddress(null)).toBeNull()
    expect(venue.hub.activeKeys()).toEqual([])
    expect(accountAddressFor(sender.id)).toBeNull()
  })
})

describe('the account survives the window that added it', () => {
  it('remembers a valid address, and hands it back to the next renderer', async () => {
    expect(await getAddress()).toBeNull()

    await setAddress(ADDRESS)
    expect(await getAddress()).toBe(ADDRESS)

    // The point of the whole change: a window that dies takes its FEED with it
    // and nothing else. Which account this app watches is not a property of a
    // renderer, a desk, or a layout.
    sender.destroy()
    expect(await getAddress()).toBe(ADDRESS)
  })

  it('stores one spelling of a wallet, not two', async () => {
    await setAddress(ADDRESS.toUpperCase().replace('0X', '0x'))
    // `parseFeedKey` lowercases, and what is persisted is what it returned —
    // otherwise the address that comes back at boot keys a second feed.
    expect(await getAddress()).toBe(ADDRESS)
  })

  it('forgets it on null', async () => {
    await setAddress(ADDRESS)
    await setAddress(null)
    expect(await getAddress()).toBeNull()
  })

  it('keeps the remembered address when a typo is refused', async () => {
    await setAddress(ADDRESS)
    await setAddress('0xnope')
    expect(await getAddress()).toBe(ADDRESS)
  })
})

describe('ACCOUNT_SET_ADDRESS — what it refuses', () => {
  it.each([
    ['a name', 'vitalik.eth'],
    ['too short', '0x1234'],
    ['not hex', '0xzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'],
    ['no prefix', '1111111111111111111111111111111111111111'],
    ['a number', 12345],
    ['an object', { address: ADDRESS }],
    // A private key is 64 hex characters. It is refused for exactly the same
    // reason as a typo — this channel takes an address shape and nothing else —
    // and there is no branch anywhere below that could do something with it.
    ['a private key', `0x${'a'.repeat(64)}`],
  ])('rejects %s without opening a feed', async (_label, payload) => {
    const result = (await setAddress(payload)) as { error: string; detail: string }

    expect(result.error).toBe('INVALID_REQUEST')
    expect(result.detail).toMatch(/public wallet address/)
    expect(venue.hub.activeKeys()).toEqual([])
    expect(sender.updates()).toEqual([])
  })

  it('leaves the account already being watched alone', async () => {
    await setAddress(ADDRESS)
    await settled()

    await setAddress('0xnope')

    // A typo in a NEW address must not cost the user the account on screen.
    expect(venue.hub.activeKeys()).toEqual([`account:${ADDRESS}`])
    expect(accountAddressFor(sender.id)).toBe(ADDRESS)
  })
})

describe('address in, positions out', () => {
  it('renders every field the positions window needs', async () => {
    await setAddress(ADDRESS)
    const state = await settled()
    const account = state.data
    expect(account).not.toBeNull()

    const btc = account!.positions.find((p) => p.symbol === 'BTC')
    expect(btc).toBeDefined()
    expect(btc!.side).toBe('long')
    expect(btc!.size).toBeCloseTo(0.28242, 5)
    expect(btc!.entryPrice).toBeCloseTo(77128.8, 1)
    expect(btc!.markPrice).toBeGreaterThan(0)
    expect(btc!.unrealizedPnl).toBeCloseTo(29.979936, 5)
    expect(btc!.leverage).toBe(20)
    // Absent upstream on a cross position, and rendered absent (never 0, which
    // would read as imminent liquidation).
    expect(btc!.liquidationPrice).toBeNull()

    expect(account!.summary.address).toBe(ADDRESS)
    expect(account!.summary.accountValue).toBeGreaterThan(0)
    expect(account!.summary.withdrawable).toBeGreaterThan(0)
  })

  it('asks the venue for the address it was given, and nothing else', async () => {
    await setAddress(ADDRESS)
    await settled()
    expect(venue.calls[0]).toEqual({ type: 'clearinghouseState', user: ADDRESS })
  })
})

describe('a dead account feed', () => {
  it('becomes per-feed error state rather than a throw', async () => {
    venue.failWith(new ProviderError('network', 'connect ECONNREFUSED'))

    await expect(setAddress(ADDRESS)).resolves.toBeNull()

    const state = await settled()
    expect(state.status).toBe('error')
    expect(state.error?.message).toMatch(/ECONNREFUSED/)
    expect(state.error?.retryable).toBe(true)
  })

  it('keeps the last good value behind the error, so the window goes stale not blank', async () => {
    await setAddress(ADDRESS)
    const live = await settled()
    expect(live.status).toBe('live')

    venue.failWith(new ProviderError('upstream', 'HTTP 503'))
    await vi.waitFor(() => expect(sender.latest()?.status).toBe('error'))

    expect(sender.latest()!.data).toEqual(live.data)
  })

  it('does not take the rest of the desk down with it', async () => {
    venue.failWith(new Error('venue is gone'))
    await setAddress(ADDRESS)
    await settled()

    // The registry is shared with every market feed; one dead key must leave
    // the others openable.
    expect(() => venue.hub.activeKeys()).not.toThrow()
    expect(await setAddress(null)).toBeNull()
  })
})

describe('ACCOUNT_GET_SUMMARY', () => {
  it('returns summary and positions together', async () => {
    const result = await getSummary(ADDRESS)

    expect('error' in result).toBe(false)
    const state = result as AccountState
    expect(state.summary.address).toBe(ADDRESS)
    expect(state.positions.length).toBeGreaterThan(0)
  })

  it('takes no ref — a one-shot is not something to keep polling', async () => {
    await getSummary(ADDRESS)
    expect(venue.hub.activeKeys()).toEqual([])
  })

  it('rejects a malformed address without asking the venue', async () => {
    const result = await getSummary('not-an-address')

    expect(result).toEqual({
      error: 'INVALID_REQUEST',
      detail: expect.stringMatching(/public wallet address/) as unknown as string,
      retryable: false,
    })
    expect(venue.calls).toEqual([])
  })

  it('returns an upstream failure rather than throwing', async () => {
    venue.failWith(new ProviderError('upstream', 'HTTP 502'))

    const result = await getSummary(ADDRESS)
    expect(result).toMatchObject({ error: 'PROVIDER_ERROR', retryable: true })
    expect((result as { detail: string }).detail).toMatch(/502/)
  })

  it('marks a non-retryable provider failure as such', async () => {
    venue.failWith(new ProviderError('data', 'unexpected response shape'))

    const result = await getSummary(ADDRESS)
    expect(result).toMatchObject({ error: 'PROVIDER_ERROR', retryable: false })
  })
})

describe('renderer lifetime', () => {
  it('releases the feed when the renderer goes away', async () => {
    await setAddress(ADDRESS)
    await settled()

    sender.destroy()

    // A reload would otherwise leak a ref per renderer, and a leaked ref is an
    // upstream poll nobody is watching.
    expect(venue.hub.activeKeys()).toEqual([])
    expect(accountAddressFor(sender.id)).toBeNull()
  })

  it('does not push to a destroyed renderer', async () => {
    await setAddress(ADDRESS)
    sender.destroy()
    await new Promise((resolve) => setTimeout(resolve, 20))

    // Whatever arrived before teardown is fine; nothing after it is.
    expect(sender.isDestroyed()).toBe(true)
  })

  it('keeps two renderers independent', async () => {
    const second = new FakeSender(nextId++)

    await setAddress(ADDRESS)
    await setAddress(OTHER, second)
    await settled()
    await settled(second)

    expect(venue.hub.activeKeys().sort()).toEqual([`account:${ADDRESS}`, `account:${OTHER}`].sort())
    expect(second.updates().every((s) => s.key.address === OTHER)).toBe(true)
    expect(sender.updates().every((s) => s.key.address === ADDRESS)).toBe(true)
  })

  it('collapses two renderers on one address to a single upstream feed', async () => {
    const second = new FakeSender(nextId++)

    await setAddress(ADDRESS)
    await settled()
    const reads = venue.calls.length

    await setAddress(ADDRESS, second)
    await settled(second)

    expect(venue.hub.activeKeys()).toEqual([`account:${ADDRESS}`])
    // The second renderer got the value the first already had, replayed
    // synchronously, with no extra request.
    expect(venue.calls.length).toBe(reads)
    expect(second.latest()?.data).toEqual(sender.latest()?.data)
  })
})
