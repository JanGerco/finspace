// Address handling. "Connect wallet" in FinSpace means pasting a PUBLIC address,
// so these functions are the whole of what the app accepts from a user
// about their account — and the last place to be strict about it.

import { describe, expect, it } from 'vitest'
import { isValidAddress, normalizeAddress, shortenAddress } from './account'

const VALID = '0x010461c14e146ac35fe42271bdc1134ee31c703a'

describe('isValidAddress', () => {
  it('accepts 0x plus 40 hex digits, in any case', () => {
    expect(isValidAddress(VALID)).toBe(true)
    expect(isValidAddress(VALID.toUpperCase().replace('0X', '0x'))).toBe(true)
    // Users paste lowercase addresses out of block explorers constantly;
    // rejecting them over a checksum would be hostile and pointless here.
    expect(isValidAddress('0x' + 'A'.repeat(40))).toBe(true)
  })

  it('tolerates surrounding whitespace from a paste', () => {
    expect(isValidAddress(`  ${VALID}\n`)).toBe(true)
  })

  it('rejects anything that is not exactly an address', () => {
    expect(isValidAddress('')).toBe(false)
    expect(isValidAddress('0x')).toBe(false)
    expect(isValidAddress(VALID.slice(0, -1))).toBe(false)
    expect(isValidAddress(VALID + '0')).toBe(false)
    expect(isValidAddress(VALID.slice(2))).toBe(false)
    expect(isValidAddress('0x' + 'z'.repeat(40))).toBe(false)
    expect(isValidAddress('vitalik.eth')).toBe(false)
  })

  it('rejects secrets that must never be treated as an address', () => {
    // A private key is 0x + 64 hex. The length check is what stops one being
    // accepted, stored, and sent upstream as if it were an account id.
    expect(isValidAddress('0x' + 'a'.repeat(64))).toBe(false)
    expect(isValidAddress('legal winner thank year wave sausage worth useful legal')).toBe(false)
  })
})

describe('normalizeAddress', () => {
  it('lower-cases and trims, so one wallet is one cache key', () => {
    expect(normalizeAddress(`  ${VALID.toUpperCase()} `)).toBe(VALID)
  })

  it('is idempotent', () => {
    expect(normalizeAddress(normalizeAddress(VALID))).toBe(normalizeAddress(VALID))
  })
})

describe('shortenAddress', () => {
  it('keeps the head and tail a trader recognises', () => {
    expect(shortenAddress(VALID)).toBe('0x0104…703a')
  })

  it('leaves a short string alone rather than making it longer', () => {
    expect(shortenAddress('0x1234')).toBe('0x1234')
  })
})
