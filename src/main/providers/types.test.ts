// What a failed provider call actually SAYS.
//
// The interesting case is the one that shipped for a while and read as a bug in
// the app rather than in the network: `fetch` in Node/undici throws
// `TypeError: fetch failed`, so a window with no DNS said "market context for
// BTC: fetch failed" — a sentence with no network in it, no host in it, and no
// hint that plane mode was on. The reason is one or two `cause` hops down.
//
// Every failure shape here is hand-built. Nothing in this file makes a network
// call, on purpose: "what does an ENOTFOUND look like" is a question about a
// shape, and asking the internet for it would make the test as flaky as the
// condition it describes.

import { describe, expect, it } from 'vitest'
import { ProviderError, describeCause, toProviderError } from './types'

/** The shape undici actually throws: a TypeError whose message is useless and
 *  whose `cause` is the OS error, complete with `code`. */
function fetchFailed(cause: unknown): TypeError {
  const error = new TypeError('fetch failed')
  Object.defineProperty(error, 'cause', { value: cause, configurable: true })
  return error
}

function osError(message: string, code: string): Error {
  const error = new Error(message)
  Object.assign(error, { code })
  return error
}

describe('describeCause', () => {
  it('reaches past "fetch failed" to the reason underneath', () => {
    const detail = describeCause(
      fetchFailed(osError('getaddrinfo ENOTFOUND api.hyperliquid.xyz', 'ENOTFOUND')),
    )

    expect(detail).toContain('getaddrinfo ENOTFOUND api.hyperliquid.xyz')
    // The outer frame is kept: it says which layer died, and a reader who stops
    // after the first clause is still no worse off than before.
    expect(detail).toContain('fetch failed')
  })

  it('appends the code when the message does not already carry it', () => {
    const detail = describeCause(
      fetchFailed(osError('Connect Timeout Error', 'UND_ERR_CONNECT_TIMEOUT')),
    )
    expect(detail).toContain('UND_ERR_CONNECT_TIMEOUT')
  })

  it('does not repeat a code the message already spells out', () => {
    const detail = describeCause(osError('connect ECONNREFUSED 127.0.0.1:80', 'ECONNREFUSED'))
    expect(detail).toBe('connect ECONNREFUSED 127.0.0.1:80')
    expect(detail).not.toContain('(ECONNREFUSED)')
  })

  it('unwraps an AggregateError, which is how a dual-stack lookup fails', () => {
    const aggregate = new AggregateError(
      [
        osError('connect ECONNREFUSED 127.0.0.1:443', 'ECONNREFUSED'),
        osError('connect ECONNREFUSED ::1:443', 'ECONNREFUSED'),
      ],
      'All promises were rejected',
    )
    const detail = describeCause(fetchFailed(aggregate))

    expect(detail).toContain('127.0.0.1:443')
    expect(detail).toContain('::1:443')
  })

  it('says the same thing once when the aggregate says it twice', () => {
    const aggregate = new AggregateError([
      osError('getaddrinfo EAI_AGAIN api.hyperliquid.xyz', 'EAI_AGAIN'),
      osError('getaddrinfo EAI_AGAIN api.hyperliquid.xyz', 'EAI_AGAIN'),
    ])
    const detail = describeCause(fetchFailed(aggregate))

    expect(detail.match(/EAI_AGAIN/g)).toHaveLength(1)
  })

  it('finds a cause nested through an object that is not an Error', () => {
    // undici does not do this; a wrapper in someone's dependency will.
    const detail = describeCause(fetchFailed({ toString: () => 'proxy refused' }))
    expect(detail).toContain('proxy refused')
  })

  /* ── Totality. This runs on the failure path of every provider call, so a
     describer that throws turns a legible outage into a crash.            */

  it('terminates on a cyclic cause chain', () => {
    const a = new Error('outer')
    const b = new Error('inner')
    Object.defineProperty(a, 'cause', { value: b, configurable: true })
    Object.defineProperty(b, 'cause', { value: a, configurable: true })

    expect(() => describeCause(a)).not.toThrow()
    expect(describeCause(a)).toBe('outer — inner')
  })

  it('survives a `code` accessor that throws', () => {
    const error = new Error('something broke')
    Object.defineProperty(error, 'code', {
      get() {
        throw new Error('nope')
      },
    })

    expect(describeCause(error)).toBe('something broke')
  })

  it('survives a `cause` accessor that throws', () => {
    const error = new Error('outer')
    Object.defineProperty(error, 'cause', {
      get() {
        throw new Error('nope')
      },
    })

    expect(describeCause(error)).toBe('outer')
  })

  it('survives a toString that throws', () => {
    const hostile = {
      toString() {
        throw new Error('nope')
      },
    }
    expect(() => describeCause(hostile)).not.toThrow()
    expect(describeCause(hostile)).toBe('unknown error')
  })

  it('handles null, undefined and primitives', () => {
    expect(describeCause(null)).toBe('unknown error')
    expect(describeCause(undefined)).toBe('unknown error')
    expect(describeCause('plain string')).toBe('plain string')
    expect(describeCause(42)).toBe('42')
  })

  it('reports something for an error with an empty message', () => {
    expect(describeCause(new Error(''))).toBe('unknown error')
  })

  it('bounds a chain built in a loop', () => {
    let deepest = new Error('frame 0')
    for (let i = 1; i < 50; i += 1) {
      deepest = new Error(`frame ${i}`, { cause: deepest })
    }

    const detail = describeCause(deepest)
    // Four frames at most, so one pathological chain cannot become a paragraph
    // in a 200px window body.
    expect(detail.split(' — ')).toHaveLength(4)
  })

  it('clamps a frame long enough to be an error page rather than an error', () => {
    const detail = describeCause(new Error('x'.repeat(5_000)))
    expect(detail.length).toBeLessThan(200)
    expect(detail.endsWith('…')).toBe(true)
  })

  it('flattens whitespace, because a window body is one line', () => {
    expect(describeCause(new Error('line one\n  line two'))).toBe('line one line two')
  })
})

describe('toProviderError', () => {
  it('prefixes the context and keeps the original cause for the log', () => {
    const cause = fetchFailed(osError('getaddrinfo ENOTFOUND api.hyperliquid.xyz', 'ENOTFOUND'))
    const error = toProviderError('network', 'market context for BTC', cause)

    expect(error).toBeInstanceOf(ProviderError)
    expect(error.kind).toBe('network')
    expect(error.retryable).toBe(true)
    expect(error.message).toBe(
      'market context for BTC: fetch failed — getaddrinfo ENOTFOUND api.hyperliquid.xyz',
    )
    // The cause is not flattened away — only the MESSAGE is. electron-log wants
    // the stack, and the stack is on the object.
    expect(error.cause).toBe(cause)
  })

  it('never throws, whatever it is handed', () => {
    for (const cause of [null, undefined, 0, '', Symbol('s'), { a: 1 }, new Error('x')]) {
      expect(() => toProviderError('upstream', 'ctx', cause)).not.toThrow()
    }
  })
})
