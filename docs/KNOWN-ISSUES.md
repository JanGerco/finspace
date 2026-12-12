# FinSpace — known issues

Defects and open design questions that exist in the shipped code **right now**.

Ordered by severity. Each entry says what is wrong, the evidence, why it is
still open, and what fixing it means — including where fixing it is a judgement
call rather than a task. If you fix one, delete it here in the same change; an
entry left standing "for history" will be read as live.

- **Last updated:** 2026-09-10
- **Open:** 2, 3, 4, 8, 9, 10, 12, 13. Entries 1, 5, 6, 7 and 11 are fixed and
  summarised under *Fixed, and why they are worth remembering* at the bottom.
- **The gaps in the numbering are deliberate.** Source and test comments cite
  entries by number (`docs/KNOWN-ISSUES.md 12`), so numbers are never reused or
  shifted. A hole in the sequence is cheaper than a comment pointing at the
  wrong defect.
- The end-to-end "definition of done" harness (`e2e/definition-of-done.ts`)
  last ran twice in a row live on 2026-09-09, both **11 pass · 0 fail · 2 not
  verifiable**, first attempt. Steps 5 and 10 are the two a human has to check
  by eye. Neither `tile_workspace` nor `resize_seam` is called by any of its
  thirteen steps, so the harness shows those two tools did not break the
  journey, not that they work; separate live probes cover that.

---

## 2. The comparison contract only binds comparisons that use the tool

**Severity: medium — it is the inverted desk, through a side door.**

`compare_symbol` enforces its postcondition in the reducer, so the
semantically inverted desk cannot come out of *it*. A comparison hand-built from
`create_window` still can, and what points the model at the tool is the prompt.

The surface shrank from five remembered pins to one tool choice. It did not
vanish.

**The tell:** if you ever see turn 2 fall back to `create_window` instead of
`compare_symbol`, that is this hole opening. The end-to-end harness would catch
the resulting desk at step 9; nothing catches the tool choice itself.

**The obvious contract fix was tried and is wrong (2026-08-24).** Do not
rebuild it. The rule was: refuse `create_window` when it pins a NEW window to a
symbol other than the workspace symbol while at least one existing window still
follows.

That signature is the textbook case of context binding, term for term —
`Chart A -> workspace, Funding -> workspace, Chart B -> ETH`, on a BTC desk —
which is the *correct* desk, and whose follow-through the product requires.
It is in the repo as the `context.test.ts` Scenario D fixture, built through
`createWindow`, and it is what `defaultContextBinding`'s own comment ("add an
ETH chart beside BTC") exists to produce.

Ten live probe turns settled it: *"add an ETH funding window, and leave
everything else exactly as it is"* produces exactly that desk via
`create_window` in **6 runs out of 6**, while *"add an ETH funding window"* goes
through `compare_symbol` in 4 of 4. The model separates the two readings
correctly from the user's words. **The reducer sees the same desk in both
cases** — so the predicate is a function of intent, not of state, which is the
objection that killed reducer auto-pinning when `compare_symbol` was designed.
Worse, the refusal would name `compare_symbol` as the remedy, and
`compare_symbol` pins every following window: the trader who said "leave
everything else alone" gets everything else silently bound. Narrower variants
of the rule fail for the same reason.

**What is left, for whoever takes this next.** The hole is narrow and real: a
comparison the user asks for in comparison language, answered by hand with
`create_window`. Nothing in the ten probe turns is that case, so **how often it
actually happens is still unmeasured** — that number is the first thing worth
having, and it needs a targeted live probe, not the end-to-end harness (whose
comparison turn goes through `compare_symbol` and never exercises this path).
A contract-level fix has to
distinguish a comparison from a deliberate one-off cross-symbol window, and the
only thing that does is the request, which means the honest places to put it are
the tool descriptions and the prompt — where it already is.

---

## 3. Positions have never been watched rendering

**Severity: low — proven correct at the boundary, unseen on screen.**

The live harness sets a real public address through the real
`ACCOUNT_SET_ADDRESS` handler and asserts `ACCOUNT_UPDATE` arrives `status=live`
with every account field present and finite.

What remains is purely visual: adding an address to a running app and watching a
position render. The app has been run by a human since, but whether an address
was added during that session is not recorded.

---

## 4. Distribution requires Claude Code installed and logged in

**Not a bug — a design consequence, recorded so it is not discovered late.**

The agent runs on the user's Claude Code subscription via
`@anthropic-ai/claude-agent-sdk`, which spawns the Claude Code CLI. That is why
FinSpace stores no credential at all, which is the right trade for now.

It also means the packaged app depends on Claude Code being present and
authenticated on the machine. Fine for development and for a demo. The day
FinSpace ships to another trader, this is the question to answer — and it is the
point at which an API-key path would come back, along with everything
`SECURITY.md` currently guarantees by not having one.

---

## 8. The desk fits the viewport at the END of a turn, not during it — and on a resize or move turn, not even then

**Severity: low for the intermediate frames; medium for the second half below,
which is new evidence and a wider claim than this entry carried before.**

**The second half first, because it is the worse one.** The title of this entry
was true while every observed turn ended in `arrange_workspace`. A turn that
ends in `resize_window` or `move_window` does not, and then the END state
overflows too:

| Live turn, 2026-09-09 | Desk rows after | Uncovered cells |
|---|---|---|
| *"Make the chart bigger."* | 20 → **32** | 96 |
| *"Make the chart much bigger."* | 20 → **34** | 72 |
| *"Make the chart take up about two thirds of the screen."* | 20 → **24** | 16 |
| *"…move positions to the bottom of the desk."* | 20 → **29** | 108 |
| *"I'm squinting at these candles — blow the chart up."* | 20 → **34** | 72 |
| *"Slide the market stats across to the far left of the desk."* | 20 → **26** | 72 |

**Six runs out of six**, across two sets of phrasings. Each reached the right
tool — that part of the tool descriptions works — and each left a desk that
scrolls with holes in it. It had never been seen before because these two tools
had never been called live.

**It is now the normal outcome of a normal request.** "Make the chart bigger" is
not an edge case.

**The fix is probably not code.** `resize_seam` and `tile_workspace` were called
in the same set of live runs and are the only two of the eight that ended at
exactly 20 rows with every cell covered — the seam because one side grew by what
the other gave up, the tile because every template spans the full width. The
model reached for the seam **the moment the sentence mentioned keeping the desk
full, and not otherwise**. So the first thing to try is `resize_window`'s
description steering harder toward `resize_seam` on a tiled desk, not a new
retile. The store's `withFill` retile is deliberately on the manual paths only —
see entry 9; filling after every command put a resized window straight back to
the size it started at.

The end-to-end harness runs on 2026-09-09 do **not** bear on this: neither tool
was called in either run, because none of the thirteen steps asks for one.

---

**The original entry, unchanged, follows.**

**Severity: low — the end state is correct; the frames on the way there are not.
3 instrumented live runs out of 3, identical.**

The loop emits a `workspace` event after **every** tool call, deliberately, so
the desk rearranges while the agent is still talking. Reading those
intermediate desks rather than only the last one — which no run before
2026-08-25 did — turn 1 of a build looks like this:

```
3 windows, 20 rows, a tiling
create_window     ->  4 windows, 26 rows, 36 uncovered cells
create_window     ->  5 windows, 26 rows, 12 uncovered cells
create_window     ->  6 windows, 36 rows, 102 uncovered cells
arrange_workspace ->  6 windows, 20 rows, a tiling
```

For a second or two the desk is 36 rows against a 20-row viewport, most of it
below the fold, and then it snaps back. `.grid-host` scrolls, so nothing is
clipped, and the final desk fits the viewport.

**What this changes is what "fits" means.** "The desk fits the viewport" is
currently a property of the last frame of a turn, not of the turn. Every
measurement behind it — including the end-to-end harness's `foldReport` — reads
the desk once, after the turn. Per-call reporting is in
`e2e/probe-untouched-tools.ts`.

It is genuinely low. The cause is that `create_window` places one window at a
time via `findSlot`, with no idea another two are coming, and the model closes
with `arrange_workspace` — which is what its tool description tells it to do,
and which it did in 6 runs out of 6. Nothing here is a wrong state; it is an
honest intermediate one shown at 60fps.

**Whether it is worth fixing cannot be settled from a terminal.** It may read as
the desk assembling itself, which is the feedback live rearrangement exists to
give, or as a jump. That is a judgement for a human, and it should be answered
by watching one build turn, not by adding a metric.

**Do not fix it by suppressing the intermediate events** — they are the entire
mechanism of live rearrangement, and a desk that only moves once at the end is
the thing the streaming was built to avoid.

---

## 9. A moved window can leave a hole behind it

**A consequence of the tiling rules, chosen deliberately.**

A seam drag keeps the desk full by construction, a swap is two windows changing
seats, and the layout picker rebuilds the whole thing. The two gestures that can
open a hole are the CORNER resize — free-form on purpose, the deliberate way out
of the tiling — and the other two halves of the move gesture: a window inserted
beside another, or moved onto free cells, vacates the slot it was in. That slot
closes upward the way a closed window's does, so what is left is at worst a gap
at the bottom of a column, and it stays until the next add, close, or template.

That trade is the point. Swapping alone could reorder a desk but never REGROUP
one: with every seat taken there was no way to say "this belongs next to that",
and the answer to a desk with a hole in it is one click of the layout picker.

Two smaller consequences of the same design, both intended, both worth knowing:

- The room for an insert comes out of ONE window — the one under the cursor —
  and never out of a neighbour nobody pointed at. It is refused rather than
  squeezed when either half would be too small to render what stands in it,
  which is why some edges simply never light up.
- Alt-dragging a window from over the CHART CANVAS starts the move and may also
  pan the chart underneath, because lightweight-charts listens on its own canvas
  and the gesture cannot be taken back from it. The header is unaffected; Alt is
  the power-user path.

---

## 10. Two paths exist, are tested, and nothing reaches them

**Severity: low each. Listed together because the shape is what matters.
Narrowed from four to three and then to two on 2026-09-09, as each got a real
caller.**

Found by scanning for callers outside tests, on 2026-08-24, after two separate
bugs of exactly this shape landed in one day: the agent-action flash was built,
green, and had never fired for the agent, and `npm run typecheck` exited 0
while checking zero files. **A green test proves the function works,
not that anything reaches it.** This is what is left of what that scan turned up.

| Path | Reached by | Note |
|---|---|---|
| `arrange` (store) | nothing | No UI path, and the palette did not become one. `Ctrl+K` `arrange` compiles to a `ToolCall` — `command-grammar.ts` returns `{name: 'arrange_workspace'}` — and dispatches through `applyCommandCall`, so it goes past this method rather than through it. The agent arranges through the reducer in main. Verified again 2026-09-09: no caller outside tests. |
| `ACCOUNT_GET_SUMMARY` | the live end-to-end harness only | Main handler, preload method and tests all exist; **no renderer caller.** The account **feed** pushes updates, so the app never needs to pull. Narrowed rather than closed on 2026-09-09: `e2e/definition-of-done.ts` invokes it for steps 2 and 3, so it is no longer alive *only* in its own tests — but the shipped app still never calls it, which is what this entry is about. |

**`applyAgentCall` came off this list on 2026-09-09**, when the palette and the
hotkeys were mounted in `App.tsx`. Both dispatch through
`workspaceStore.applyCommandCall`, which routes through `applyAgentCall`, and a
test reads `workspaceStore.ts` from disk and counts exactly one `applyToolCall(`
call site so a second path cannot appear unseen.

**`configureWindow` came off this list too**, and it is the worked
example of what closing a row costs: it was the renderer half of entry 5, and the
affordance that entry asked for is its caller. Nothing was added to the store to
do it. Both closures are the same shape — the renderer half of a feature that is
genuinely wanted, closed by wanting the feature. Of the two rows left, one is a
method the feature that would have used it routed around, and one is a
reasonable pull path for a future caller.

**Do not delete them reflexively.** The defect is that nothing says they are
unreached, so the next person reads a tested method as a working feature. Either
wire them up or mark them, but do not leave them ambiguous.

`tile` was suspected and cleared — `LayoutMenu` uses it through a selector.

---

## 12. Telemetry can see who turned the key, but only ever sees the agent

**Severity: low as a defect, and it is the whole of the question whether
traders use the palette, the agent, or both. New on 2026-09-09, found while
adding the field that was supposed to close it.**

`tool_call` now carries `origin` — the same three-member `ReducerOrigin` the
reducer attributes the call to, allowlisted explicitly in `EVENT_FIELDS` and
asserted against `ReducerOrigin` itself in `telemetry.test.ts`, so a fourth
origin arrives as a red test. `loop.ts` passes one constant to both the reducer
and the log, so the two cannot disagree.

**It will nevertheless read `agent` on 100% of lines, forever, on the current
architecture.** 15 of 15 in the live run of 2026-09-09. The reason is not the
field:

- Telemetry is written in **main** and read from disk. There is no channel
  carrying events up from the renderer.
- The palette and the hotkeys apply their tool calls in the **renderer**, via
  `workspaceStore.applyCommandCall`. Main never sees them. Neither does a hand
  on the grid.
- So the only `tool_call` events that exist are the ones `loop.ts` writes, and
  every one of those is the agent's by definition.

Whether traders use the palette, the agent, or both **is still unanswerable**,
and the honest reading of the field today is "which of the
calls main can see issued this one", not "who built this desk".

What main *can* see is the second-order signal, and it is real but coarse:
`recordWorkspaceDelta` runs on the desk the renderer sends up with the next
`AGENT_SEND`, so a window the user added between turns is recorded
`window_created … by: user`. That misses a user who never sends an instruction —
which is exactly the population that question wants to count.

`scripts/read-telemetry.ts` prints the split and prints this caveat underneath
it, so nobody reads `agent 100%` as a finding.

**Closing it needs one IPC channel** — renderer → main, fire-and-forget, one
line per command-origin tool call — and that is a deliberate decision, not a
task: it is the first thing the renderer would push into the telemetry log, and
the privacy argument (`serializeEvent` is the only way a line reaches disk) has
to hold for a payload that crosses a process boundary. Do not piggyback it on
`AGENT_SEND`; a palette-only session would report nothing, which is the answer
being wrong in the direction that looks like data.

---

## 13. An all-caps header becomes a wrongful refusal the day the venue lists the word in it

**Severity: low today, and it does not stay low by anything we control. New on
2026-09-10, found while making the title-contract tests pass against a dynamic
symbol universe.**

The title contract refuses a header naming an asset the window is not pinned
to. That check used to consult a three-member tuple; it now consults the venue's
whole listing, and `symbolNamedIn` (`src/shared/workspace/context.ts`) tells
a ticker from an English word by **case** and by nothing else:

```ts
// src/shared/workspace/context.ts, symbolNamedIn
if (raw !== raw.toUpperCase()) continue
```

That rule is right, and its own docblock argues for it correctly: once the venue
lists several hundred markets, ordinary English words are tickers, and
`Overnight risk` must stay a legal header on a venue that lists RISK. The
shout is what keeps the docblock's promise that a title claiming nothing is
always fine.

**What it cannot do is tell a shouted ticker from a shouted sentence.** Measured
against a universe containing `WATCH` and `RISK`:

| Title | Outcome |
|---|---|
| `Squeeze watch` | accepted |
| `Squeeze Watch` | accepted |
| `Overnight risk` | accepted |
| `Squeeze WATCH` | **refused** — "names WATCH, but this window follows the workspace symbol" |
| `SQUEEZE WATCH` | **refused** |
| `Overnight RISK` | **refused** |

An all-caps header is an ordinary way to write one. So is a header that shouts
one word for emphasis. Both are refused the day Hyperliquid lists the word — and
the refusal tells the trader to pin the window to a market they have never heard
of, which is the least useful thing it could say.

**Why this is worse than the hole beside it.** `symbolNamedIn`'s docblock
already names and accepts the inverse: all-lowercase `eth funding` goes
unrecognised, "a real hole and the deliberate direction to err in". That one
**under**-reaches, which is the direction the function's own rule says to err
in. This one **over**-reaches, in the one function whose whole rule is not to,
and it is the failure mode the design note calls a wrongful refusal.

**And it arrives without a code change.** Every other entry in this register is
reached by someone running the app. This one is latent in a set nobody in this
repo owns: it turns up when the venue lists a ticker that is also an English
word a trader shouts, which is a fact about Hyperliquid's listing page on some
future Tuesday. There is no test that can go red for it in advance, because the
universe is fetched.

**What is pinned today.** `reducer.test.ts` puts `WATCH` in the title block's
universe on purpose (`src/shared/workspace/reducer.test.ts`), so *"Squeeze
watch"* proves the shout rule rather than passing for want of an English ticker.
The shouted cases above are **not** in the suite — they are the behaviour this
entry is about, and pinning them would read as endorsing them.

**Fixing it is a design decision, not a task**, which is why it is written up
rather than fixed. The options are not equivalent and none is free:

- **Require a non-shouted token in the title.** `SQUEEZE WATCH` claims nothing
  because the whole string is shouted; `BTC Funding` still claims BTC. Cheap,
  and it gives up on the all-caps header that really does name a market.
- **Require the ticker to be a minority of the title's words.** Same idea,
  weaker cliff, harder to explain in a refusal message.
- **Narrow the check to titles the model wrote.** The live defect this contract
  exists for was the model's (`{title: "ETH Funding", config: {symbol: "BTC"}}`).
  A human typing their own header is a different risk, and the one-action-layer
  rule — the store and the screen must not drift, whoever made the change — may
  not want that distinction drawn.
- **Accept it and say so** — add the over-reach to `symbolNamedIn`'s docblock
  beside the under-reach it already admits, and let the refusal message carry
  the escape hatch. Honest, and it leaves a trader stuck at a header they cannot
  type.

Whoever takes it should read section 1 of `docs/design/symbol-universe.md` first: the
brand certifies syntax, the universe certifies listing, and this is the seam
between them — a string that is well-formed, listed, and not being used as a
ticker at all.

---

## Fixed, and why they are worth remembering

Not a changelog — these are here because each one taught a rule that still
applies.

- **A defect can be introduced and closed in quick succession, and the rule it
  taught outlives both.** Entry 11: `applyToolCall` hardcoded
  `createdBy: 'agent'`, so once the command layer made it the palette's dispatch
  path too, a window a hand added with `Ctrl+K` was recorded as the
  agent's — and worse than the attribution, a palette command that changed
  nothing would have answered a person with copy written for a model
  (*"Nothing changed — do not report a resize"*). It was fixed as
  entry 11 predicted: a third origin. `ReducerOptions.createdBy` became
  `'user' | 'command' | 'agent'`, `applyToolCall` takes the origin from its
  options and defaults to `'agent'` so the agent loop is unchanged, and
  `'command'` counts as a user for attribution and as neither for wording.
  **The constraint that entry carried forward is the thing to keep:** the
  refusal must not weaken on the agent path, because an agent that cannot see
  its own no-op is entry 1 coming back. It did not — `reducer.test.ts`,
  `workspaceStore.test.ts` and `App.test.tsx` each pair the quiet user path and
  the readable command path with the agent path still saying *"do not report"*.
  The fix was cheap because the defect was written up by the change that
  introduced it, before anyone had to rediscover it.
- **Two sentences of tool description made the desk ignore "make the chart
  bigger", and the model was following its instructions correctly the whole
  time.** The highest-severity defect this register ever carried, and there was
  no bug in it. `systemPrompt.ts` named *"make the chart bigger"* as the literal
  case for `resize_window`; `TOOL_DESCRIPTIONS` then told the model, at the point
  of use, that `resize_window` was a tool for which *"arrange_workspace is
  usually better"* and that `move_window` was *"rarely the right tool"*. The
  description won, 6 live runs out of 6. `arrange_workspace` on a five-window
  desk hands the already-primary chart the 8×12 it already had, returns `ok`, and
  the model narrates an enlargement that never happened — no error, no
  structured refusal to correct from, and the turn looks successful from every
  angle except the user's. **What it cost to find was six live sessions of a
  script written for something else.** The two tools had roughly 104 end-to-end
  harness runs behind them and not one live call, because the harness never
  asks for a resize. The fix: each tool names the case it owns, `arrange_workspace` carries the converse steer so
  the three agree instead of competing, and `tools.test.ts` names the withdrawn
  sentences literally so they cannot come back. The other half of the fix is that
  `resizeWindow` and `moveWindow` refuse a no-op rather than returning `ok`, so
  the same lie cannot be told by a different route. Proven live: four
  phrasings, `resize_window` in three of three and `move_window` in one of
  one, sizes read off the desk rather than guessed (8×9 → 10×12, → 12×14, →
  8×13), narration matching the geometry every time.
  **Rules: a prompt instruction loses to a contradicting one at the point of use
  — the tool description is where the model is standing when it chooses. And a
  tool nothing has ever called is unmeasured however many end-to-end runs it has
  sat through.** Two limits on the closure, recorded rather than smoothed over:
  the descriptions were written with the probe's own phrasings in hand, so those
  four runs are one clean run per phrasing and not a rate; and
  all four desks ended over the twenty-row viewport with holes in them, which is
  entries 8 and 9 becoming the normal outcome of a normal request rather than a
  new defect.

- **The mutator was there, tested, and had nothing in front of it.** Order-book
  depth, derivatives mode, tape length and the positions table's scope were
  settable by `configure_window` and by nothing else, so a window added by hand
  kept its schema default until somebody asked the agent — the last hole in
  the parity between what a hand can do and what the agent can do. `configureWindow` had been a user mutator on the
  store the whole time, which is why this entry was also a row in entry 10's
  dead-path table: what was missing was the affordance, not the path. Fixed
  with a third chip in the window header, generated from
  `WINDOW_CONFIG_PATCH_SCHEMAS` through the same `toJsonSchema` that builds the
  model's tool schema — so the chip and the action space are two renderings of
  one description, a seventh config field grows a control in the commit that adds
  it, and a type with nothing left to configure shows no chip rather than an
  empty menu. **Rule: parity between the hand and the agent is a property of the
  schema, not of the component. Derive the control from the contract and it
  cannot drift.**

- **A refusal the reducer had already written in full was shown to nobody.**
  `lastResult` had no reader in the UI, so a manual mutation the reducer refused
  failed in silence. The case that named it: the title contract refuses a binding
  change that would falsify a header, so the symbol picker on a window titled
  "BTC Funding" did nothing at all when you released it back to the desk. The
  refusal was correct; the silence was the defect. Fixed with a
  seven-second alert line above the status bar carrying `WorkspaceError`'s own
  words, the offending term and the zod issue beside it, because *"that did not
  work"* would have been cheaper and worth nothing. Success stays silent: the
  desk is its own receipt. **Rule: `ok` is not the only outcome worth rendering,
  and the specific half of a refusal is the whole of its value.** What happened
  next is the part worth remembering. The resize fix above had just made a
  no-op a refusal; react-grid-layout fires `onResizeStop` on a grab-and-release
  that changes no size; so two correct changes, landing minutes apart, put copy
  addressed to a language model — *"Nothing changed — do not report a resize"* —
  in front of the person who had just done it. Neither change shows it on its
  own. It was found by reading the two together and fixed by making a no-op
  silent for `createdBy: 'user'` and a refusal for the agent. **Rule: two
  changes that are each right can be wrong together, and only someone reading
  them together will see it.**

- **Two tested reducer actions the UI could reach and the agent could not.**
  `tileWorkspace` and `resizeSeam` had no tool in front of them, so *"tile this
  2×2"* and *"give the chart more room"* had nowhere to land. That was a
  deliberate line when it was drawn, and it is here rather than simply deleted
  because of what changed its status: the command palette made it a blocker.
  The command layer compiles every keystroke to a `ToolCall`, so a layout
  command with no tool behind it would have needed a second dispatch path — the
  one thing the architecture exists to prevent. Fixed with schemas,
  descriptions and dispatch rows, and a coverage test that fails if a published
  tool has no reducer branch. **The cost this entry named has now been paid, in
  both halves.** Adding a tool costs a full end-to-end harness re-run: that ran
  twice on 2026-09-09, 11 pass · 0 fail · 2 not verifiable each time, first
  attempt. Both tools also have a live call each, on the first attempt, and both
  did what was asked.
  **The two halves are separate and neither substitutes for the other**, which
  is the sharpest thing this entry taught: no step of the harness calls either
  tool, so the harness says the journey did not break, and only the probes say the
  tools work. **Rule: publishing a tool is not the same as knowing what the
  model does with it, and no unit test will tell you.**

- **`dispose` released everything all along; the harness did not.** The
  register named the agent-SDK path — most likely the spawned Claude Code CLI —
  as the handle keeping node alive after disposal. Measured with
  `process.getActiveResourcesInfo()` and `process._getActiveHandles()`, the
  child process is gone within a second of a turn answering, and what was
  actually left was `Timeout×3`: `Promise.race([turn, sleep(180_000)])`, once
  per turn, three turns. **Winning a race does not cancel the loser** — the
  losing 180s timer stays pending and ref'd. No feed refcount leak existed; the
  registry, hub and account feed all release cleanly. **Rule: a plausible
  suspect is not a diagnosis. Name the handle before you fix anything — and
  bisect with a throwaway probe rather than paying for a whole end-to-end run to
  learn one fact.**

- **A header could lie, and the prompt was holding it.** `title` overrode the
  generated name and nothing compared it to the window; a live run produced
  `{title: "ETH Funding", config: {symbol: "BTC", mode: "open-interest"}}`. The
  fix is a reducer check, but the part worth remembering is the case that
  motivated its strictness: a title naming an asset on a window that FOLLOWS the
  desk is true when written and false after `set_workspace_context`, **with no
  call on that window in between**. **Rule: state validated at write time can go
  stale without a write. If nothing will re-check it, refuse the input that can
  rot rather than the state that has.**

- **Scenario D was a coin flip.** The failing desk was *semantically inverted
  while looking correct on screen*: BTC windows following, SOL windows pinned.
  Invisible to a human and to unit tests; only an assertion on `contextBinding`
  caught it. **Rule: a desk that looks right can be structurally wrong — assert
  the binding, not the appearance.**
- **`compare_symbol` caused its own regression.** Making the desk smaller made a
  different rule harder to follow: with one window instead of three, *"the
  rest"* meant a single window, and re-pinning it was a one-call shortcut that
  beat release-then-move on every local measure. **Rule: a prompt rule that
  explains the mechanism fails when the shortcut gets cheaper. State the goal.**
- **The first-token gap did not exist.** It was assumed the user watches
  nothing for 10–13s of turn 2; instrumentation showed something reaches the
  screen in 2.5–5.8s in 30 turns out of 30. First-token time measures the
  closing sentence, not the first thing a user sees. **Rule: measure what the
  user perceives, not the metric that was easiest to add.**
