import { describe, expect, it } from 'vitest'
import {
  formatCount,
  formatPct,
  formatPrice,
  formatSignedUsd,
  formatSize,
  formatUsd,
  formatUsdCompact,
  priceDecimals,
  signClass,
} from './format'

describe('formatPrice', () => {
  it('scales decimals to magnitude', () => {
    expect(priceDecimals(112_431.4)).toBe(1)
    expect(formatPrice(112_431.42)).toBe('112,431.4')
    expect(formatPrice(4_182.5551)).toBe('4,182.56')
    expect(formatPrice(205.4127)).toBe('205.413')
    expect(formatPrice(0.041274)).toBe('0.04127')
  })

  it('renders a missing value as a dash, not as zero', () => {
    // A feed that has not arrived is not a price of 0, and rendering it as one
    // is the difference between "no data" and "the market went to zero".
    expect(formatPrice(null)).toBe('—')
    expect(formatPrice(undefined)).toBe('—')
    expect(formatPrice(Number.NaN)).toBe('—')
  })
})

describe('money', () => {
  it('compacts by order of magnitude', () => {
    expect(formatUsdCompact(1_940_000_000)).toBe('$1.94B')
    expect(formatUsdCompact(312_400_000)).toBe('$312.4M')
    expect(formatUsdCompact(84_200)).toBe('$84.2K')
    expect(formatUsdCompact(912)).toBe('$912')
    expect(formatUsdCompact(-1_500_000)).toBe('-$1.5M')
  })

  it('keeps cents where the number is a balance', () => {
    expect(formatUsd(184_500.5)).toBe('$184,500.50')
    expect(formatUsd(-12.3)).toBe('-$12.30')
  })

  it('always signs PnL', () => {
    // A positive number beside a negative one reads as a different kind of
    // value unless both carry a sign.
    expect(formatSignedUsd(1234.5)).toBe('+$1,234.50')
    expect(formatSignedUsd(-1234.5)).toBe('-$1,234.50')
    expect(formatSignedUsd(0)).toBe('+$0.00')
  })
})

describe('percentages', () => {
  it('takes fractions and prints percent', () => {
    expect(formatPct(0.0123)).toBe('+1.23%')
    expect(formatPct(-0.0123)).toBe('-1.23%')
    expect(formatPct(0.0000125, 4)).toBe('+0.0013%')
  })

  it('can drop the leading plus where a sign would be noise', () => {
    expect(formatPct(0.5, 1, false)).toBe('50.0%')
  })
})

describe('sizes and counts', () => {
  it('scales size decimals so small and large both read', () => {
    expect(formatSize(1_250)).toBe('1,250')
    expect(formatSize(1.85)).toBe('1.850')
    expect(formatSize(0.0421)).toBe('0.0421')
  })

  it('rounds counts to whole units', () => {
    expect(formatCount(24_812.4)).toBe('24,812')
  })
})

describe('signClass', () => {
  it('is neutral at exactly zero', () => {
    expect(signClass(0)).toBe('')
    expect(signClass(null)).toBe('')
    expect(signClass(1)).toBe('v-up')
    expect(signClass(-1)).toBe('v-down')
  })
})
