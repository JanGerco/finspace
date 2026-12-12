// Which venue gets used, and — the part that matters — what the app says it is.

import { describe, expect, it } from 'vitest'
import { resolveDataSource } from './source'

describe('resolveDataSource', () => {
  it('obeys an explicit choice', () => {
    expect(resolveDataSource({ FINSPACE_DATA: 'live', NODE_ENV: 'development' })).toBe('live')
    expect(resolveDataSource({ FINSPACE_DATA: 'fixture', NODE_ENV: 'production' })).toBe('fixture')
  })

  it('ignores case and stray whitespace, because this is typed by hand', () => {
    expect(resolveDataSource({ FINSPACE_DATA: '  Fixture ' })).toBe('fixture')
  })

  it('falls through a value it does not recognise rather than guessing', () => {
    expect(resolveDataSource({ FINSPACE_DATA: 'yes' })).toBe('live')
  })

  // The default flipped: a dev run used to come up on the synthetic venue and
  // now comes up on Hyperliquid. Both halves are pinned separately, because the
  // two used to differ and the whole point of the change is that they no longer
  // do — a future edit that reintroduces a dev-only default should turn one of
  // these red and say so plainly.
  it('defaults to live in development', () => {
    expect(resolveDataSource({ NODE_ENV: 'development' })).toBe('live')
    expect(resolveDataSource({ ELECTRON_RENDERER_URL: 'http://localhost:5173' })).toBe('live')
  })

  it('defaults to live in a packaged build', () => {
    expect(resolveDataSource({ NODE_ENV: 'production' })).toBe('live')
    expect(resolveDataSource({})).toBe('live')
  })

  // Fixture data is now something you only ever get by asking for it — which is
  // the one behaviour a trader's safety depends on, so it is asserted even
  // where dev is concerned and the old default would have made it pass anyway.
  it('never reaches the synthetic venue unless asked', () => {
    expect(resolveDataSource({ NODE_ENV: 'development', ELECTRON_RENDERER_URL: 'http://x' })).toBe(
      'live',
    )
    expect(
      resolveDataSource({ NODE_ENV: 'development', FINSPACE_DATA: 'fixture' }),
    ).toBe('fixture')
  })
})
