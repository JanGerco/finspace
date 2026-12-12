# The dynamic symbol universe

**A design note, written before the refactor it describes.** What follows is
six decisions and the reason for each. Where a decision was close, the rejected
option is named — a design note that only records what was chosen is a note
nobody can argue with later.

The fact this answered: `src/shared/primitives.ts` said
`SYMBOLS = ['BTC','ETH','SOL']` and that widening it was "a deliberate act".
Three assets was right for a first version and is wrong for a product, and the fraction
of Hyperliquid FinSpace can see **shrinks on its own** as the venue lists more
markets. Everything below follows from replacing one closed tuple with a set
nobody in this repo owns.

---

## 1. How `Symbol` is typed

**Decision: a branded string.**

```ts
declare const SYMBOL_BRAND: unique symbol
export type Symbol = string & { readonly [SYMBOL_BRAND]: 'Symbol' }
```

**What the brand buys.** With the closed union gone, the only thing left saying
that a symbol is *checked data* rather than any string is the type. Every
provider signature in `providers/types.ts` reads `getQuote(symbol: Symbol)`, and
under a plain `string` alias it would read `getQuote(symbol: string)` — at which
point `getQuote(windowId)` and `getQuote(address)` both compile. The brand keeps
the front door: a value becomes a `Symbol` only by passing `isSymbol`,
`toSymbol` or `symbolSchema`, and those are the three places the rule lives.

**What it costs, measured rather than guessed.** The brand was prototyped
against the tree before this note was written. It breaks **three** non-test
source files (`fixture/series.ts`, `fixture/provider.ts`,
`shared/workspace/context.ts`) — all three for `Record<Symbol, …>` maps that a
dynamic universe kills anyway — and roughly **160 lines across 22 test files**,
of which 124 are the single error "string is not assignable to Symbol" on a
literal. That is mechanical, and it is the real price: every one of those lines
becomes a cast or a constructor call, and a cast is a place a test stops
checking.

**What it explicitly does NOT buy, and this is the part to remember.**
`toSymbol('NOTAMARKET')` returns a perfectly good `Symbol`. The brand certifies
*syntax* — a well-formed ticker — and syntax is the cheap half. The expensive
half is "does the venue list it", which is a fact about the world at 14:02 and
cannot be a type. So the brand is a reminder, not a guarantee, and sections 2
and 4 below are where the guarantee actually lives.

**Rejected: `type Symbol = string`.** Cheaper by 160 lines and honest about the
brand being fiction. Rejected because `primitives.ts` describes itself as "the
ONE contract between the workspace protocol, the provider layer, and the UI",
and a contract in which every party's parameter is `string` documents nothing.

**The canonical form is the venue's own spelling, not upper case.** Hyperliquid
lists `kPEPE`, `kSHIB`, `kBONK` — the `k` means 1000x and upper-casing it
produces a ticker the exchange does not have. So `Symbol` carries the venue's
string exactly. Case-insensitive matching is a *human input* concern and is
handled where humans type (sections 5 and 6), never by rewriting the stored
value.

**The charset is narrow on purpose:** `/^[A-Za-z0-9][A-Za-z0-9._-]{0,23}$/`. No
colon, and no slash. `feedKeyId` builds `candles:${symbol}:${timeframe}`, so a
symbol containing a colon would collide two feeds into one key — a symbol that
could contain the separator is a registry bug waiting for the venue to list the
wrong ticker. Hyperliquid spot pairs (`PURR/USDC`, `@107`) fail this pattern,
which is correct: they are out of scope (section 7).

---

## 2. Where the universe comes from, and when

**Decision: `MarketDataProvider.listSymbols()` is the source of truth, fetched
once at boot in main, cached per process, refreshed lazily behind a TTL.**

`listSymbols()` exists today as a validation helper whose implementation is
`SYMBOLS.filter(listed)` — it can only ever return a subset of the three. It
stops filtering and returns what the venue lists, **ordered by 24h notional
volume, descending**. The ordering is not decoration: it is what makes "the
common markets" a derived fact rather than a hand-maintained list, and it costs
nothing, because the Hyperliquid implementation already reads `metaAndAssetCtxs`
and `dayNtlVlm` is in the response it already parses.

**Three states, not two.** The universe is `null` (never loaded), or a list.
`null` is not the same as empty, and the difference decides everything below.

**Cold start with no network: nothing is refused.** While the universe is
`null`, the listing check in section 4 passes everything that is syntactically a
symbol. The alternative — refusing every symbol because we could not reach the
venue — would make an offline app reject its own saved desks, which is a worse
failure than showing a window that cannot fill. The venue-outage line already
tells the user the venue is unreachable; it does not need help from the reducer.

**Where the cache lives: `src/shared/symbol-universe.ts`, one per process.** The
reducer runs in main *and* in the renderer, so the universe has to be reachable
from shared code in both. Main fills it from the provider service at boot; the
renderer fills it from the existing `MARKET_FETCH {kind:'symbols'}` request —
**no new IPC channel**, because the channel is already there and
`src/shared/ipc-channels.ts` is not a file to grow casually.

**On the reducer's purity**, which this does dent. `reducer.ts` opens by
promising "no I/O, no clock except one injectable timestamp" — and `nowIso()`
already reads `Date.now()` when the caller does not supply one. The universe is
the same shape of ambient fact and gets the same treatment: injectable
(`setSymbolUniverse`, which is how every test drives it), with a default that
reads the process cache. It is a fact about the venue, not application state,
and it is not written by the reducer.

**Refresh: lazily, on read, behind a TTL — not on a timer.** A timer polling
Hyperliquid while nobody is looking at the app is cost with no reader. A market
listed five minutes ago is reachable as soon as anything asks the universe a
question after the TTL lapses.

**The fixture venue lists exactly the three it has data for** — BTC, ETH, SOL.
That is not a leftover of the old constant; it is the truthful answer for a
venue whose entire dataset is three recorded snapshots. It also keeps
`FINSPACE_DATA=fixture` a meaningful test of the whole path: a universe of three
that came from `listSymbols()` exercises the same code as a universe of three
hundred.

---

## 3. How the agent learns what exists

**Decision: one new tool, `list_symbols`, taking an optional query.** The system
prompt stops enumerating symbols and says what the universe is and how to look
in it. `symbolSchema` in the tool JSON Schema becomes a pattern plus a
description.

`z.enum(SYMBOLS)` put three values in front of the model on every turn. It
cannot put three hundred, and the JSON Schema is not the place to try.

```
list_symbols({ query?: string }) -> { symbols: [...], total: n }
```

No query returns the busiest markets (section 2's ordering, capped). A query
returns the markets matching it, case-insensitively, so
`list_symbols({query:'hy'})` answers "is HYPE listed and how is it spelled" in
one call.

**Why a tool rather than injecting the common set into the prompt.** The prompt
is the tempting option — zero latency, and the top twenty covers most requests.
It was rejected for one reason: a list baked into the prompt at turn start is a
**second source of truth** that can disagree with `listSymbols()`, and when it
does, the model is confidently wrong about what exists. It is also silent about
the tail, which is exactly the part of the universe this whole change is for. A
model that spends one round-trip finding out that `SUI` is spelled `SUI` is
paying for a correct answer; a model guessing from a stale prompt list is
getting a wrong one for free.

**The cost, stated plainly:** turns that name an unfamiliar market now cost one
extra tool call, of the order of a second. Turns naming a market already on the
desk cost nothing, because the desk state the model reads already carries it.

**This changes tool definitions**, and a change to what the model is given
needs a full live run of the end-to-end harness (`e2e/definition-of-done.ts`);
unit tests cannot say what the model does with a new tool. The re-run is part
of this work, not a follow-up.

---

## 4. What a delisted symbol does to a saved desk

**Decision: the load never fails and never rewrites the desk. The window
degrades on screen into a named "unlisted market" state.**

`symbolSchema` is syntactic (section 1), so `deserializeWorkspace` accepts a
market Hyperliquid dropped last week exactly as it accepts one it still lists.
The desk loads whole: same windows, same bindings, same geometry.

What changes is what the window draws. `WindowBody` compares the resolved symbol
against the loaded universe and, when the universe **is** loaded and does not
contain it, renders a placeholder that names the market and the venue and offers
nothing false — instead of subscribing to a feed whose only possible outcome is
`not-found`. When the universe is `null`, no window is degraded and the existing
feed-error path stands, unchanged.

**Rejected: dropping the window**, the way `withoutRetiredWindows` drops an
`agent` window. Wrong analogy. A retired window type is *our* decision and
permanent; a delisting is the venue's and may not be — markets get relisted, and
a bad fetch is a possibility we cannot exclude. Throwing away a window the user
built, on the strength of a REST call that returned 200ms ago, is not a
degradation, it is data loss.

**Rejected: rebinding the window to the workspace symbol.** It leaves a desk
that looks fine and shows something other than what was saved, with nothing on
screen saying so. That is precisely the drift between store and screen that
the single action layer exists to prevent.

**Also refused at the front door.** A tool call or a command naming a market the
venue does not list is refused by the reducer with a message that says so — the
listing check, which is the guarantee section 1's brand cannot give. That is
what stops a *new* unlisted window being created; section 4's degradation is
only ever for desks saved before the delisting.

---

## 5. How the grammar survives

An earlier note on the command grammar predicted this exactly, and it is the
specification:

> `classify()` reads a word as a symbol, a timeframe, a venue, a window type or
> a layout template, and that is only sound while those sets share no words.
> `command-grammar.test.ts` asserts it. When `SYMBOLS` becomes the venue's whole
> listing, a market called `OI` or `TAPE` will collide with a window-type alias
> and that test will fail — which is the intended outcome. The fix at that point
> is to make symbols require a sigil or a position, not to widen the alias
> table.

**Decision: position first, with a sigil as the escape hatch.**

`classify()` keeps its fixed order and the closed vocabularies keep winning:
timeframe, venue, window-type alias, layout template, number. What changes is
the symbol case. It moves to **last**, and it is no longer a membership test
against a tuple — it is a lookup in the loaded universe. So:

- `oi` is the derivatives window, as it always was, even on the day Hyperliquid
  lists a market called OI.
- `hype`, `sui`, `kpepe` are markets, because nothing closed claims those words.
- `$oi` is the market OI. `$` is the sigil, it is what a trader already writes
  in front of a ticker, and it needs no teaching. It is the only way to reach a
  market whose name a keyword shadows.

**The failing test is not silenced.** `command-grammar.test.ts`'s disjointness
assertion is replaced, not deleted, and the replacement is stronger: it drives a
universe containing `OI`, `TAPE` and `NEW` through `classify` and asserts that
each still reads as its closed kind, and that the `$`-prefixed form reaches the
market. Special-casing the colliding names — which is what widening the alias
table amounts to — would make the rule depend on which markets exist today.

---

## 6. What the palette does with hundreds of rows

**Decision: symbol commands leave the fixed registry and become a dynamic group,
resolved against the query.**

`commands.ts` derives `context.symbol.X` and `compare.X` from `SYMBOLS`. At
three markets that is six rows; at the venue's whole listing it is six hundred,
in whatever order the venue returned them, and nine of them would hold a
`Ctrl+N` binding for no reason anyone could learn. The registry widening
automatically is right in principle — it is what the file was built for — and
unusable in practice for this one group.

So `COMMANDS` keeps only the rows whose count is bounded by the **protocol**:
window types, timeframes, layout templates, the focused-window actions. Markets
come from a function of the query and the universe, capped, producing `Command`
rows of the same type, built with the same `call()` helper, compiling to the
same `ToolCall`. **There is still one dispatch path** and the palette still does
not know what a store is.

**The digit hotkeys survive by changing what they mean.** `Ctrl+1..9` bound to
`SYMBOLS[0..8]` was alphabetical only by accident. They now bind to the first
nine markets of the universe **as the venue orders them** — busiest first, per
section 2 — which today is BTC, ETH, SOL and tomorrow is whatever is being
traded. The help sheet is generated from the same rows, so a listed binding is
still the key that fires.

---

## 7. What is deliberately not in this change

- **Spot markets.** Hyperliquid lists perps and spot; the provider reads
  `metaAndAssetCtxs`, which is perps. "Venue: Hyperliquid perpetuals" is the
  stated scope, and widening the *kind* of market is a different decision from
  widening the *set*.
- **HIP-3 builder-deployed perps.** They live under separate dexs (`perpDexs`)
  and reaching them means a second universe with a namespace. Named here because
  HIP-3 is one of the reasons to do this work at all — this change makes the
  several hundred markets of the main dex reachable, and leaves the other dexs
  for whoever wants them.
- **A future watchlist and screener.** They need a multi-symbol feed. This
  change is their precondition and not their start.

---

*Written 2026-09-10, before any source change. If the code contradicts
something above, the note is what was wrong and it should be amended in the
same commit as the contradiction.*
