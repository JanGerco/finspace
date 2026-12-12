// The one desk-wide statement about market data: the venue is unreachable.
//
// Why this exists at all. Every window renders its own failure through
// FeedFallback, which is right (show the error inside the relevant window,
// allow retry) and was the only thing on screen the day the default data source
// became live Hyperliquid. Open the app in plane mode and you got six windows
// each saying "market context for BTC: fetch failed", six Retry buttons, six
// independent backoffs — and nowhere, in any of it, the sentence "your network
// is down". Six copies of a symptom are not a diagnosis.
//
// So this component says the thing no window can say, because no window can see
// the other five. It is the ONLY place in the renderer that reasons across
// feeds, and it is deliberately one line of text and one button: this is meant to be a
// terminal, so there is no modal, no toast, no card with an icon. It borrows the
// status bar's vocabulary wholesale — 22-26px strip, mono, a 5px square status
// light, grey text with one coloured phrase — because it is the same kind of
// object as the status bar: a permanent statement about the state of the venue,
// which is exactly what DataSourceBadge already is one row below.
//
// It does NOT replace the per-window message. A trader looking at a chart needs
// to know THAT chart is stale; a trader looking at the desk needs to know the
// venue is gone. Both are true at once, and each is said once.

import type { JSX } from 'react'
import type { FeedKeyId, FeedState } from '@shared/models/feed'
import { retryAllFailedFeeds, useMarketStore } from '@/stores/marketStore'

/**
 * Two feeds, not one.
 *
 * A single feed erroring with `network` is not evidence of a venue-wide outage —
 * it is the ordinary per-window case, and collapsing it into a desk-wide claim
 * would be exactly the regression this component must not cause. One dead
 * request cannot distinguish "the venue is gone" from "that one call is gone",
 * and on a desk with a single window there is nothing to collapse anyway: the
 * window's own message is already the only message, and a second statement of
 * the same fact one row down is noise, not help.
 *
 * Two independent keys failing at the transport layer is a different claim. The
 * REST client only produces `network` for a fetch that never got an answer, so
 * two of them means the venue is not answering anyone.
 */
const MIN_FEEDS_FOR_VENUE_WIDE = 2

export interface VenueOutage {
  /** Feeds currently reporting a `network` failure. */
  down: number
  /** One representative full message, for the title attribute. The strip itself
   *  does not print it: the reason is already on screen once per window, and
   *  what the strip adds is the part nothing else says. */
  detail: string
}

/**
 * Is the VENUE unreachable, as opposed to some feed on it?
 *
 * The predicate is deliberately hard to satisfy, and the two vetoes are the
 * interesting part:
 *
 *  - **A live feed vetoes it.** A feed carrying current data is proof the venue
 *    answers. Whatever is wrong is not "the venue is unreachable".
 *
 *  - **An error of any OTHER kind vetoes it.** `not-found`, `data` and
 *    `upstream` all mean the venue *replied* — with a null, with a shape we
 *    could not parse, with an HTTP 503. A reply is a reachable venue. This is
 *    also what keeps a bad symbol in its own window: a 404 on SOL leaves the
 *    other feeds live, and even if they were all failing, its own kind would
 *    veto the collapse.
 *
 * Feeds still `loading` neither support nor veto. That is not a compromise, it
 * is required: a trades key has no one-shot read on Hyperliquid, so a trades
 * window sits in `loading` for the entire outage and never errors. A predicate
 * that demanded "every feed errored" would be silenced forever by one open
 * trades window — which is precisely the desk this was written for.
 */
export function venueOutage(feeds: Record<FeedKeyId, FeedState>): VenueOutage | null {
  let down = 0
  let detail = ''

  for (const feed of Object.values(feeds)) {
    if (feed.status === 'live') return null
    if (feed.status !== 'error' || feed.error === null) continue
    if (feed.error.kind !== 'network') return null
    down += 1
    if (detail === '') detail = feed.error.message
  }

  return down >= MIN_FEEDS_FOR_VENUE_WIDE ? { down, detail } : null
}

/**
 * What to tell the user to do about it — and the one sentence in this file that
 * is allowed to differ between builds.
 *
 * The tempting line is "try npm run dev:fixture". It is genuinely useful in
 * `npm run dev`, and it is a LIE in a packaged build: there is no npm script in
 * there, and telling a trader whose desk just went dark to run a package
 * manager is worse than telling them nothing. So the hint is gated rather than
 * softened — each audience gets a sentence that is true for it, and neither
 * gets a sentence hedged into uselessness.
 *
 * A parameter rather than a read of the build flag, so both branches are
 * reachable from a test; the single read of the flag lives in the component.
 */
export function venueOutageAdvice(dev: boolean): string {
  return dev
    ? 'check your network — or run npm run dev:fixture for synthetic prices'
    : 'check your network connection — retrying automatically'
}

/**
 * The strip. Renders nothing at all unless the venue is unreachable.
 *
 * Placement (App.tsx, immediately above the status bar) is argued there.
 */
export function VenueOutageLine(): JSX.Element | null {
  const feeds = useMarketStore((st) => st.feeds)
  const source = useMarketStore((st) => st.source)

  const outage = venueOutage(feeds)
  if (outage === null) return null

  // "hyperliquid" comes from the source, exactly as DataSourceBadge derives
  // "hyperliquid live" from it — in this version `live` IS Hyperliquid, and
  // keeping the two in step matters more than inventing a second way to name
  // the venue in the renderer. Anything that is not `live` is named
  // generically: the fixture venue does not touch the network, so if it ever
  // reaches this line something is wrong that is not the venue's identity.
  const who = source === 'live' ? 'hyperliquid' : 'market data'

  // `import.meta.env.DEV` is Vite's compile-time constant: true under
  // `electron-vite dev`, replaced with the literal `false` in the renderer
  // bundle that ships. It is the cheap correct signal for dev-vs-packaged, and
  // it is read here, once, as the literal expression — aliasing it through a
  // variable would defeat the textual substitution and evaluate to undefined in
  // the built app, which reads as "packaged" everywhere including dev.
  const advice = venueOutageAdvice(import.meta.env.DEV)

  return (
    <div
      className="flex h-[26px] shrink-0 items-center gap-2 border-t border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] px-3"
      data-testid="venue-outage"
      // Not role="alert". An alert is announced once and then gone; this is a
      // standing condition that is true until it is not, which is what a live
      // region with a polite status is for.
      role="status"
    >
      <span className="dot dot-alert" aria-hidden />
      <span
        className="t-hint text-[rgb(var(--alert))]"
        title={outage.detail === '' ? undefined : outage.detail}
      >
        {who} unreachable
      </span>
      <span className="text-[rgb(var(--border-strong))]" aria-hidden>
        |
      </span>
      {/* Plural unconditionally: the predicate does not fire below two. */}
      <span className="t-hint">{`${outage.down} feeds down`}</span>
      <span className="text-[rgb(var(--border-strong))]" aria-hidden>
        |
      </span>
      <span className="t-hint">{advice}</span>

      <div className="flex-1" />

      {/* One button for what would otherwise be six clicks. Every window keeps
          its own Retry: this is the shortcut, not the replacement. */}
      <button type="button" className="btn" onClick={() => retryAllFailedFeeds()}>
        Retry all
      </button>
    </div>
  )
}
