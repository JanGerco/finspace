// The captured dataset, checked two ways.
//
//   1. It still matches what the generator produces. A change to `series.ts`
//      that was not intended shows up here as a failing test rather than as a
//      chart that quietly looks different next week.
//   2. It is worth using. Data that is self-inconsistent, or that misses the
//      cases a window has to render, is worse than no fixture at all — a test
//      passing against it would prove nothing.

import { describe, expect, it } from 'vitest'
import { asSymbol } from '@shared/primitives'
import { FixtureAccountProvider, FixtureMarketDataProvider } from './provider'
import { FIXTURE_SYMBOLS } from './series'
import { FIXTURE_CAPTURE_ADDRESS, FIXTURE_CAPTURE_AT } from './capture-instant'
import {
  capturedAccount,
  capturedCandles,
  capturedFundingHistory,
  capturedOrderBook,
  capturedSnapshot,
} from './captured'

const now = (): number => FIXTURE_CAPTURE_AT
const market = new FixtureMarketDataProvider({ now })
const account = new FixtureAccountProvider({ now })

const REGENERATE = 'run `npm run fixtures:capture` if this change was intended'

describe('the captured files match the generator', () => {
  it.each([...FIXTURE_SYMBOLS])('%s snapshot', async (symbol) => {
    expect(capturedSnapshot(symbol), REGENERATE).toEqual(await market.getMarketSnapshot(symbol))
  })

  it.each([...FIXTURE_SYMBOLS])('%s order book', async (symbol) => {
    expect(capturedOrderBook(symbol), REGENERATE).toEqual(await market.getOrderBook(symbol))
  })

  it.each([...FIXTURE_SYMBOLS])('%s funding history', async (symbol) => {
    expect(capturedFundingHistory[symbol], REGENERATE).toEqual(
      await market.getFundingHistory(symbol, 7 * 24 * 3_600_000),
    )
  })

  it('candle series', async () => {
    expect(capturedCandles['BTC:15m'], REGENERATE).toEqual(
      await market.getCandles(asSymbol('BTC'), '15m', { limit: 200 }),
    )
    expect(capturedCandles['ETH:1h'], REGENERATE).toEqual(
      await market.getCandles(asSymbol('ETH'), '1h', { limit: 120 }),
    )
    expect(capturedCandles['SOL:1m'], REGENERATE).toEqual(
      await market.getCandles(asSymbol('SOL'), '1m', { limit: 60 }),
    )
  })

  it('account state', async () => {
    expect(capturedAccount, REGENERATE).toEqual(
      await account.getAccountState(FIXTURE_CAPTURE_ADDRESS),
    )
  })
})

describe('the captured data is worth testing against', () => {
  it('covers every market the fixture venue lists', () => {
    for (const symbol of FIXTURE_SYMBOLS) {
      expect(capturedSnapshot(symbol).quote.price).toBeGreaterThan(0)
      expect(capturedOrderBook(symbol).bids.length).toBeGreaterThan(10)
    }
  })

  it('carries both a positive and a negative 24h change', () => {
    // A dataset where everything is green never exercises the down path — and
    // the down path is half of what a trading window renders.
    const changes = FIXTURE_SYMBOLS.map((s) => capturedSnapshot(s).quote.changePct24h)
    expect(changes.some((c) => c > 0)).toBe(true)
    expect(changes.some((c) => c < 0)).toBe(true)
  })

  it('carries both signs of funding', () => {
    const rates = FIXTURE_SYMBOLS.map((s) => capturedSnapshot(s).funding.rate)
    expect(rates.some((r) => r > 0)).toBe(true)
    expect(rates.some((r) => r < 0)).toBe(true)
  })

  it('holds funding in a range a trader would recognise', () => {
    for (const symbol of FIXTURE_SYMBOLS) {
      const apr = Math.abs(capturedSnapshot(symbol).funding.annualizedRate)
      expect(apr).toBeLessThan(2)
    }
  })

  it('holds a long, a short, a cross lot and an isolated one', () => {
    const positions = capturedAccount.positions
    expect(positions.some((p) => p.side === 'long')).toBe(true)
    expect(positions.some((p) => p.side === 'short')).toBe(true)
    expect(positions.some((p) => p.marginMode === 'cross' && p.liquidationPrice === null)).toBe(true)
    expect(positions.some((p) => p.marginMode === 'isolated' && p.liquidationPrice !== null)).toBe(
      true,
    )
  })

  it('holds a winning and a losing position', () => {
    const pnls = capturedAccount.positions.map((p) => p.unrealizedPnl)
    expect(pnls.some((p) => p > 0)).toBe(true)
    expect(pnls.some((p) => p < 0)).toBe(true)
  })

  it('has enough bars to fill a chart', () => {
    expect(capturedCandles['BTC:15m'].length).toBe(200)
    expect(capturedCandles['BTC:15m'].at(-1)!.time).toBeLessThanOrEqual(FIXTURE_CAPTURE_AT)
  })
})
