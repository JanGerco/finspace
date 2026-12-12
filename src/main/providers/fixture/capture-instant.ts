// The instant the captured dataset is taken at, and the wallet it is keyed by.
//
// Its own module because both the capture script and the captured data itself
// need these, and putting them in `captured.ts` would make the script import a
// file that does not exist until the script has run.

/**
 * 2026-07-01T13:08:12Z — a weekday afternoon in UTC, hard-coded rather than
 * derived from the clock. The dataset must be byte-identical whenever it is
 * regenerated, and a `Date.now()` here would make every capture a fresh diff.
 *
 * The instant is CHOSEN, not arbitrary, and moving it is not free. The captured
 * tests require the dataset to exercise every branch a window renders — both
 * signs of 24h change, both signs of funding, a winning position and a losing
 * one — and whether an instant does that is a property of the price path. When
 * the path changed, this instant stopped covering: all three symbols came out
 * the same colour. It was re-picked by scanning weekday afternoons for one that
 * covers every branch AND stays believable while doing it (no symbol up 27% on
 * the day, no funding at four-digit APR), and preferring a clear loss over a
 * technically-negative one, because a -$500 loss on a six-figure book
 * demonstrates the branch to a test and nothing at all to a human.
 *
 * Here: BTC -0.2%, ETH -2.6%, SOL +1.3% on the day; funding positive on BTC and
 * SOL, negative on ETH; the book is +14.1k on BTC, -9.4k on ETH, +8.4k on SOL.
 * The seconds are deliberate — a capture aligned to a bar boundary would never
 * exercise the partial-bar path.
 *
 * Re-anchoring the series to an 80k BTC did NOT cost this instant, and the
 * reason is worth writing down before someone re-scans for nothing: the anchor
 * is a multiplier on the whole path, and every branch this instant has to cover
 * is a RATIO of two points on it — 24h change, funding, premium. Only the
 * position PnLs are absolute, and those follow `DEMO_BOOK`'s entries, which are
 * rescaled alongside the anchor. A change to the price path's SHAPE is what
 * invalidates an instant; a change to its level is not.
 */
export const FIXTURE_CAPTURE_AT = Date.UTC(2026, 6, 1, 13, 8, 12)

/** The wallet the captured account state is keyed by. Not a real address. */
export const FIXTURE_CAPTURE_ADDRESS = '0x00000000000000000000000000000000deadbeef'
