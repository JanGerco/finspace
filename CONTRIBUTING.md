# Contributing

Thanks for taking a look. Start with [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
for the map, and [`docs/KNOWN-ISSUES.md`](docs/KNOWN-ISSUES.md) for what is
already known to be broken or deliberately left open.

---

## The loop

```bash
npm install       # once, on a fresh clone
npm run dev       # electron-vite with HMR, on live Hyperliquid
npm run check     # typecheck + tests — the gate
npm run build     # catches things dev will not
```

Electron no longer downloads its binary during `npm install`. `npm run dev`,
`npm run dev:fixture` and `npm run preview` fetch it first through
`install-electron`, which does nothing once the right version is in place. If
you start `electron-vite` some other way on a fresh clone, run
`npx install-electron` once beforehand.

Nothing is "done" until `npm run check` passes. Run `npm run build` too before
calling a feature finished — the dev server is more forgiving than the
production build.

## Ground rules

- **Never run a bare `tsc -p …`.** Always `--noEmit`, or `npm run typecheck`.
  The tsconfigs are `composite: true`; a bare run emits declarations over the
  hand-written `src/preload/index.d.ts` and breaks typing repo-wide.
- **Keep commits focused.** Stage the paths you changed (`git add <paths>`)
  rather than everything in the tree.

## Where code goes

| If it… | it belongs in |
|---|---|
| is a type or constant two layers must agree on | `src/shared/` |
| touches the network, the model, or disk | `src/main/` |
| renders | `src/renderer/` |
| changes what a window *is* or where it goes | `src/shared/workspace/` — nowhere else |

**There must never be a second layout system.** Human drags, typed commands and
agent tool calls all go through `applyToolCall`. If you find yourself computing
geometry in the renderer or in the agent loop, stop.

**Schemas before types.** Write the zod schema, then `z.infer` the type from it.
The agent's tool contract is generated from the same schemas, which is what
keeps the model and the reducer from drifting apart.

## Testing

vitest, colocated as `*.test.ts(x)` next to the code.

- **No network in tests, ever.** Provider tests run against recorded fixtures in
  `__fixtures__/`. Re-record with `npm run fixtures:capture`; commit the JSON
  and say in the message that fixtures moved.
- Test the contract, not the implementation. The valuable tests here are the
  ones that pin an invariant — that a rejected tool call leaves the workspace
  untouched, that no `safeStorage` import exists, that the agent gets no
  built-in tools.
- If you fix a bug, the regression test comes with the fix.

## Style

Match what is already there rather than importing your own habits.

- TypeScript strict. No `any` that could be a real type; no non-null `!` where a
  guard would do.
- Comments explain *why*, and are written for the next person who has to change
  the file. The existing module headers are the model: they say what a module
  owns and what would break if you moved it.
- No periods on labels, em-dashes for pauses, uppercase tracked section headers.
  Copy is technical but warm, and empty states are short and never apologetic.
- P&L and candles use `--ok` sage and `--alert` brick, **never** pure green or
  red. That one choice is most of what keeps FinSpace from reading as a generic
  terminal. The tokens live in `src/renderer/index.css`.

## Commits and pull requests

- Present tense, describing the change: *"Financial window bodies and the
  renderer market feed"*, not *"fixed stuff"*.
- One concern per commit. Fixtures, refactors and features do not share one.
- Branch off `master`; `master` should always build. Fill in the pull request
  template — the invariants checklist is the part that matters.

## Gotchas

**Line endings.** The repo uses CRLF. Scripted multi-line edits that match on
`\n` silently no-op — they report success and change nothing. Match on
`/\r?\n/`, work line by line, and write back with the file's own line ending.

**react-grid-layout v2 is not v1.** Grouped config objects, a `compactor`
function rather than `compactType`, `useContainerWidth()` instead of the
`WidthProvider` HOC, and `Layout` is the *array* while `LayoutItem` is the item.
Read the shipped `.d.ts`.

**Running a second app instance.** `src/main/index.ts` takes a single-instance
lock, so a second `npm run dev` starts and exits 0 without opening a window.
Set `FINSPACE_USERDATA` to a scratch directory to run your own instance beside
another one.

## Licence of contributions

FinSpace is licensed under [Apache-2.0](LICENSE). Anything you submit for
inclusion is licensed under the same terms (section 5 of the licence), unless
you say otherwise up front.

## What not to add

No trade execution, wallet signing, private keys, venue API keys, automated
trading, or anything that implies them. No credential storage of any kind — see
[`SECURITY.md`](SECURITY.md); a test will fail, and it is right.
