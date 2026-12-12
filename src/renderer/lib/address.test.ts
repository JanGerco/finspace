import { describe, expect, it } from 'vitest'
import { formatAddress, isAddress, parseAddress } from './address'

const ADDR = '0x1234567890abcdef1234567890abcdef12345678'

describe('parseAddress', () => {
  it('accepts a well-formed address', () => {
    expect(parseAddress(ADDR)).toBe(ADDR)
  })

  it('normalizes case, so one account cannot be stored under two spellings', () => {
    expect(parseAddress(ADDR.toUpperCase().replace('0X', '0x'))).toBe(ADDR)
  })

  it('tolerates the whitespace a paste brings with it', () => {
    expect(parseAddress(`  ${ADDR}\n`)).toBe(ADDR)
  })

  it.each([
    ['no prefix', ADDR.slice(2)],
    ['one character short', ADDR.slice(0, -1)],
    ['one character long', `${ADDR}0`],
    ['non-hex character', `${ADDR.slice(0, -1)}z`],
    ['a seed phrase', 'correct horse battery staple'],
    ['empty', ''],
    ['just the prefix', '0x'],
    ['internal space', `${ADDR.slice(0, 20)} ${ADDR.slice(21)}`],
  ])('rejects %s', (_label, input) => {
    expect(parseAddress(input)).toBeNull()
    expect(isAddress(input)).toBe(false)
  })
})

describe('formatAddress', () => {
  it('elides the middle', () => {
    expect(formatAddress(ADDR)).toBe('0x1234…5678')
  })

  it('keeps enough of each end to tell two addresses apart', () => {
    const other = `0x1234${ADDR.slice(6, -4)}9999`
    expect(formatAddress(ADDR)).not.toBe(formatAddress(other))
  })

  it('leaves a string too short to elide alone', () => {
    expect(formatAddress('0x12')).toBe('0x12')
  })

  it('honours custom lead and tail', () => {
    expect(formatAddress(ADDR, 4, 6)).toBe('0x12…345678')
  })
})
