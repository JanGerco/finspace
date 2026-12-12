/**
 * Hyperliquid account addresses.
 *
 * Adding an account means pasting a PUBLIC address. There is no wallet
 * connection, no signature, no key — so the only thing to validate here is
 * that the string is a well-formed EVM address, and the only thing to do with
 * it is read public state.
 *
 * The EIP-55 mixed-case checksum is deliberately NOT verified: doing so needs
 * keccak-256, and the payoff (catching a typo that happens to stay 40 hex
 * characters long) does not justify pulling a hash into the renderer. A wrong
 * but well-formed address surfaces immediately anyway — the account it names
 * has no positions.
 */

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

/** Canonical storage form: lowercase, `0x`-prefixed. Case carries no meaning
 *  in an unchecked address, so normalizing prevents the same account being
 *  stored twice under two spellings. */
export function parseAddress(input: string): string | null {
  const trimmed = input.trim()
  if (!ADDRESS_RE.test(trimmed)) return null
  return trimmed.toLowerCase()
}

export function isAddress(input: string): boolean {
  return parseAddress(input) !== null
}

/**
 * Display form: `0x1234…cdef`. Long enough at both ends that two of the
 * user's own addresses are told apart at a glance, short enough for a chip in
 * the top bar. Returns the input unchanged when it is too short to elide,
 * so a partially typed value is never silently mangled.
 */
export function formatAddress(address: string, lead = 6, tail = 4): string {
  if (address.length <= lead + tail + 1) return address
  return `${address.slice(0, lead)}…${address.slice(-tail)}`
}
