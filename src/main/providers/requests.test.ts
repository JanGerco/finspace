// IPC payload validation. The renderer is our own code, but a channel is still
// a boundary: a bad window config must be rejected here rather than turned into
// a malformed request to Hyperliquid.

import { describe, expect, it } from 'vitest'
import { parseFeedKey, parseMarketFetchRequest } from './requests'

describe('parseFeedKey', () => {
  it('accepts the keys a window can legitimately ask for', () => {
    expect(parseFeedKey({ kind: 'snapshot', symbol: 'BTC' })).toEqual({
      ok: true,
      value: { kind: 'snapshot', symbol: 'BTC' },
    })
    expect(parseFeedKey({ kind: 'candles', symbol: 'ETH', timeframe: '4h' })).toEqual({
      ok: true,
      value: { kind: 'candles', symbol: 'ETH', timeframe: '4h' },
    })
  })

  it('accepts any well-formed ticker — the listing is not checked here', () => {
    // This used to reject DOGE for being outside the original three-member set.
    // There is no such set now, and this is the wrong place to ask:
    // the feed key is what a window ALREADY has, including a desk saved on a
    // market the venue dropped last week. That window degrades on screen
    // (`docs/design/symbol-universe.md`, section 4); it does not have its key refused.
    expect(parseFeedKey({ kind: 'snapshot', symbol: 'DOGE' }).ok).toBe(true)
  })

  it('rejects a symbol no feed key could carry', () => {
    // The check that IS this layer's job. `feedKeyId` builds
    // `candles:${symbol}:${timeframe}`, so a symbol carrying the separator
    // would collide two feeds into one key.
    for (const symbol of ['PURR/USDC', '@107', '', 'a'.repeat(64)]) {
      const result = parseFeedKey({ kind: 'snapshot', symbol })
      expect(result.ok, symbol).toBe(false)
      expect(result.ok === false && result.rejection.error).toBe('INVALID_REQUEST')
    }
  })

  it('rejects a timeframe the chart does not support', () => {
    expect(parseFeedKey({ kind: 'candles', symbol: 'BTC', timeframe: '3m' }).ok).toBe(false)
  })

  it('rejects a candles key with no timeframe', () => {
    expect(parseFeedKey({ kind: 'candles', symbol: 'BTC' }).ok).toBe(false)
  })

  it('rejects an unknown kind rather than passing it through', () => {
    expect(parseFeedKey({ kind: 'liquidations', symbol: 'BTC' }).ok).toBe(false)
    expect(parseFeedKey(null).ok).toBe(false)
    expect(parseFeedKey('snapshot:BTC').ok).toBe(false)
  })

  it('lower-cases an address so one wallet cannot become two cache keys', () => {
    const result = parseFeedKey({ kind: 'account', address: '0x' + 'AB'.repeat(20) })
    expect(result.ok && result.value).toEqual({ kind: 'account', address: '0x' + 'ab'.repeat(20) })
  })

  it('rejects anything that is not a public address', () => {
    expect(parseFeedKey({ kind: 'account', address: '0xdeadbeef' }).ok).toBe(false)
    expect(parseFeedKey({ kind: 'account', address: 'vitalik.eth' }).ok).toBe(false)
    // A seed phrase must never be accepted as an address by accident.
    expect(
      parseFeedKey({ kind: 'account', address: 'legal winner thank year wave sausage' }).ok,
    ).toBe(false)
  })
})

describe('parseMarketFetchRequest', () => {
  it('accepts a candle backfill with an optional limit', () => {
    expect(
      parseMarketFetchRequest({ kind: 'candles', symbol: 'BTC', timeframe: '1d', limit: 500 }).ok,
    ).toBe(true)
    expect(parseMarketFetchRequest({ kind: 'candles', symbol: 'BTC', timeframe: '1d' }).ok).toBe(true)
  })

  it('rejects a limit past what the venue will return in one response', () => {
    expect(
      parseMarketFetchRequest({ kind: 'candles', symbol: 'BTC', timeframe: '1m', limit: 100_000 }).ok,
    ).toBe(false)
    expect(
      parseMarketFetchRequest({ kind: 'candles', symbol: 'BTC', timeframe: '1m', limit: 0 }).ok,
    ).toBe(false)
    expect(
      parseMarketFetchRequest({ kind: 'candles', symbol: 'BTC', timeframe: '1m', limit: 1.5 }).ok,
    ).toBe(false)
  })

  it('accepts funding history, which the venue genuinely serves', () => {
    expect(parseMarketFetchRequest({ kind: 'funding-history', symbol: 'BTC' }).ok).toBe(true)
  })

  it('rejects a request kind the provider layer has no read for', () => {
    // Notably open-interest history: Hyperliquid publishes none, so there is no
    // request shape for it and the Derivatives window cannot ask by mistake.
    expect(parseMarketFetchRequest({ kind: 'open-interest-history', symbol: 'BTC' }).ok).toBe(false)
    expect(parseMarketFetchRequest({ kind: 'trades', symbol: 'BTC' }).ok).toBe(false)
  })

  it('explains what was wrong instead of failing silently', () => {
    const result = parseMarketFetchRequest({ kind: 'snapshot', symbol: 'PURR/USDC' })
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.rejection.detail.length).toBeGreaterThan(0)
  })
})
